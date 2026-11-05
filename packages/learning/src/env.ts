import type { RunRecord } from "@tutorio/ai";
import type { Curriculum, MathChecker } from "@tutorio/core";
import { countSessionAgentCalls, insertAgentRun, loadCurriculum, type Db } from "@tutorio/db";
import type { z } from "zod";
import type { GenerationStats } from "./generation";
import type { CodeRunner } from "./sandbox";
import type { LlmGateway, Result, LearningError, LearningErrorCode } from "./types";

/**
 * Collects every provider attempt the gateway makes. A gateway result only carries the final run (on success),
 * so earlier failed attempts reach telemetry through the gateway's `onRun` callback, keyed by trace id.
 */
export interface RunBuffer {
  onRun: (run: RunRecord) => void;
  take: (traceId: string) => RunRecord[];
}

export function createRunBuffer(): RunBuffer {
  const byTrace = new Map<string, RunRecord[]>();
  return {
    onRun(run) {
      const list = byTrace.get(run.traceId) ?? [];
      list.push(run);
      byTrace.set(run.traceId, list);
    },
    take(traceId) {
      const list = byTrace.get(traceId) ?? [];
      byTrace.delete(traceId);
      return list;
    },
  };
}

export interface Env {
  db: Db;
  gateway: LlmGateway;
  now: () => Date;
  newId: () => string;
  maxLlmCalls: number;
  runs: RunBuffer | undefined;
  defaultSlug: string | undefined;
  curriculum(slug: string): Promise<Curriculum | null>;
  /** Runs generated programs to verify output questions; null when no sandbox is available (G-010). */
  codeRunner: CodeRunner | null;
  /** Decides equivalent maths answers (T-002); null when there is no sandbox, and grading keeps its exact match. */
  mathChecker?: MathChecker | null | undefined;
  /** Receives statistics for every topic request (G-009 benchmark). */
  onGenerationStats: ((stats: GenerationStats) => void) | undefined;
  /** Drops a cached course so the next read sees questions added since (generated top-ups). */
  forgetCurriculum(slug: string): void;
}

export interface Spend {
  tokens: number;
  calls: number;
  maxTokens: number;
  maxCalls: number;
}

/** Mutable per-command bag: LLM budget flag raised while the command runs. */
export interface Scope {
  userId: string;
  /** Null for work outside a session (course generation), which the daily generation limit bounds instead. */
  sessionId: string | null;
  budgetExceeded: boolean;
  /** Token and call limits for one piece of work (a generated course); runAgent stops calling models once spent. */
  spend?: Spend;
}

export const ok = <T>(value: T): Result<T> => ({ ok: true, value });
export const fail = (code: LearningErrorCode, message: string): { ok: false; error: LearningError } => ({
  ok: false,
  error: { code, message },
});

const CURRICULUM_TTL_MS = 60_000;

export function curriculumLoader(
  db: Db,
  now: () => Date,
): { load: (slug: string) => Promise<Curriculum | null>; forget: (slug: string) => void } {
  const cache = new Map<string, { at: number; value: Curriculum }>();
  return {
    async load(slug) {
      const hit = cache.get(slug);
      if (hit !== undefined && now().getTime() - hit.at < CURRICULUM_TTL_MS) return hit.value;
      const value = await loadCurriculum(db, slug);
      if (value === null) return null;
      cache.set(slug, { at: now().getTime(), value });
      return value;
    },
    forget(slug) {
      cache.delete(slug);
    },
  };
}

export interface AgentCall<S extends z.ZodType<{ confidence: number }>> {
  tier: "fast" | "standard" | "reasoning" | "verifier";
  role: string;
  system: string;
  user: string;
  schema: S;
  /** Opaque reference such as "question:<id>"; never prompt or answer text. */
  inputReference: string;
}

/**
 * One gateway call with telemetry. Returns null on budget exhaustion or any gateway failure, so callers
 * apply their documented fallback and nothing downstream can mistake a failure for evidence.
 */
export async function runAgent<S extends z.ZodType<{ confidence: number }>>(
  env: Env,
  scope: Scope,
  call: AgentCall<S>,
): Promise<z.output<S> | null> {
  const used = scope.sessionId === null ? 0 : await countSessionAgentCalls(env.db, scope.userId, scope.sessionId);
  const spend = scope.spend;
  if (used >= env.maxLlmCalls || (spend !== undefined && (spend.tokens >= spend.maxTokens || spend.calls >= spend.maxCalls))) {
    scope.budgetExceeded = true;
    return null;
  }
  if (spend !== undefined) spend.calls += 1;
  const traceId = env.newId();
  const res = await env.gateway.call({
    tier: call.tier,
    role: call.role,
    system: call.system,
    user: call.user,
    schema: call.schema,
    traceId,
  });
  const buffered = env.runs?.take(traceId) ?? [];
  const records = buffered.length > 0 ? buffered : res.ok ? [res.run] : res.runs;
  const output: z.output<S> | null = res.ok ? res.output : null;
  for (const r of records) {
    if (spend !== undefined) spend.tokens += r.tokensIn + r.tokensOut;
    const succeeded = r.status === "succeeded" && output !== null;
    await insertAgentRun(env.db, {
      sessionId: scope.sessionId,
      userId: scope.userId,
      traceId,
      role: r.role,
      tier: r.tier,
      provider: r.provider,
      model: r.model,
      status: r.status,
      inputReference: call.inputReference,
      latencyMs: r.latencyMs,
      tokensIn: r.tokensIn,
      tokensOut: r.tokensOut,
      costEstimate: r.costEstimate,
      ...(succeeded && { output, confidence: output.confidence }),
    });
  }
  return output;
}
