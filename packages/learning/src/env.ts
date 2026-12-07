import { GatewayStreamError, type CallResult, type RunRecord, type ThinkingLevel } from "@tutorio/ai";
import type { Curriculum, MathChecker } from "@tutorio/core";
import { countSessionAgentCalls, loadCurriculum, type Db } from "@tutorio/db";
import type { z } from "zod";
import type { GenerationStats } from "./generation";
import { createStringFieldExtractor } from "./json-stream";
import { currentJobCredits } from "./jobs/credit-meter";
import { noteProviderExhausted } from "./jobs/provider-pause";
import { attemptsOf, recordRuns, type TelemetryErrorHandler } from "./run-telemetry";
import type { RunTrace } from "./run-trace";
import type { CodeRunner } from "./sandbox";
import type { LlmGateway, Result, LearningError, LearningErrorCode, LearningErrorDetails } from "./types";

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
  /** Told when an agent_run row could not be written; see `recordRuns`. */
  onTelemetryError?: TelemetryErrorHandler | undefined;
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
  /** The student's thinking level (A-004), read from the database by the caller, never from a request. Absent means Auto. */
  thinkingLevel?: ThinkingLevel;
  /** Where this work reports its stages (D-39); absent for work nobody follows live. */
  trace?: RunTrace;
}

/** Shared background work has neither a student nor a session owner. */
type AgentScope = Scope | (Omit<Scope, "userId" | "sessionId"> & { userId: null; sessionId: null });

export const ok = <T>(value: T): Result<T> => ({ ok: true, value });
export const fail = (
  code: LearningErrorCode,
  message: string,
  details?: LearningErrorDetails,
): { ok: false; error: LearningError } => ({
  ok: false,
  error: { code, message, ...(details !== undefined && { details }) },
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
  /** Set false when the reply may echo private source text to log only the run and confidence. */
  recordOutput?: boolean;
  /** Targets the gateway must not use (C-6), so an answer comes from a different provider than an earlier one. */
  avoid?: readonly { provider: string; model?: string }[];
}

/** True while the per-session and per-work budgets allow another model call; counts the call when it does. */
async function reserve(env: Env, scope: AgentScope): Promise<boolean> {
  const used = scope.sessionId === null ? 0 : await countSessionAgentCalls(env.db, scope.userId, scope.sessionId);
  const spend = scope.spend;
  if (used >= env.maxLlmCalls || (spend !== undefined && (spend.tokens >= spend.maxTokens || spend.calls >= spend.maxCalls))) {
    scope.budgetExceeded = true;
    return false;
  }
  if (spend !== undefined) spend.calls += 1;
  return true;
}

/**
 * Like `reserve`, and also asks the job's credits (A-008) which tier the call may use: `reasoning` steps down to
 * `standard` when the hold runs low, `verifier` never moves, and a call the job cannot afford is refused like a spent
 * budget (the finished work stays). Returns the call to make, or null. Outside a metered job it is exactly `reserve`.
 */
async function admit<S extends z.ZodType<{ confidence: number }>>(env: Env, scope: AgentScope, call: AgentCall<S>): Promise<AgentCall<S> | null> {
  let tier = call.tier;
  const meter = currentJobCredits();
  if (meter !== undefined) {
    const planned = meter.plan(call.tier);
    if (planned === null) {
      scope.budgetExceeded = true;
      return null;
    }
    tier = planned;
  }
  return (await reserve(env, scope)) ? { ...call, tier } : null;
}

/**
 * True when the session could make `keep` more calls after this one. Optional extras (the worked example) use it, so
 * they never push a session over its budget and leave grading or hints on fallbacks later.
 */
export async function hasSpareBudget(env: Env, scope: Scope, keep: number): Promise<boolean> {
  const used = scope.sessionId === null ? 0 : await countSessionAgentCalls(env.db, scope.userId, scope.sessionId);
  const spend = scope.spend;
  if (spend !== undefined && spend.calls + 1 + keep > spend.maxCalls) return false;
  return used + 1 + keep <= env.maxLlmCalls;
}

/** Writes one agent_run per provider attempt (ids, counts and status; never prompts) and returns the output. */
async function settle<S extends z.ZodType<{ confidence: number }>>(
  env: Env,
  scope: AgentScope,
  call: AgentCall<S>,
  traceId: string,
  res: CallResult<z.output<S>>,
): Promise<z.output<S> | null> {
  const spend = scope.spend;
  const records = attemptsOf(env.runs, traceId, res);
  const output: z.output<S> | null = res.ok ? res.output : null;
  // The gateway refused because what is left of the budget cannot hold a reply: same outcome as `reserve` refusing.
  if (!res.ok && res.error.code === "over_budget") scope.budgetExceeded = true;
  // Every provider is out of quota or money: a job in the runner pauses and resumes instead of failing (A-009).
  if (!res.ok && res.error.code === "exhausted") noteProviderExhausted();
  if (spend !== undefined) for (const r of records) spend.tokens += r.tokensIn + r.tokensOut;
  await recordRuns(
    env.db,
    { sessionId: scope.sessionId, userId: scope.userId, traceId, inputReference: call.inputReference },
    records,
    call.recordOutput === false && output !== null ? { confidence: output.confidence } : output,
    env.onTelemetryError,
  );
  return output;
}

/** The tokens left to the job: the smaller of its token budget and what its credits still buy on this tier (A-008). */
function budgetFor(tier: AgentCall<z.ZodType<{ confidence: number }>>["tier"], scope: AgentScope): { budgetTokens?: number } {
  const left = scope.spend === undefined ? undefined : Math.max(0, scope.spend.maxTokens - scope.spend.tokens);
  const credit = currentJobCredits()?.tokenCap(tier);
  if (left === undefined) return credit === undefined ? {} : { budgetTokens: credit };
  return { budgetTokens: credit === undefined ? left : Math.min(left, credit) };
}

/**
 * `budgetTokens` is what the work may still spend (A-006): the gateway sizes the reply to fit it, so the check in
 * `reserve` is never overshot by the last call. The per-role ceiling and input limit are applied inside the gateway.
 */
const gatewayInput = <S extends z.ZodType<{ confidence: number }>>(call: AgentCall<S>, traceId: string, scope: AgentScope) => ({
  tier: call.tier,
  role: call.role,
  system: call.system,
  user: call.user,
  schema: call.schema,
  traceId,
  ...(scope.thinkingLevel !== undefined && { thinkingLevel: scope.thinkingLevel }),
  ...budgetFor(call.tier, scope),
  ...(call.avoid !== undefined && call.avoid.length > 0 && { avoid: call.avoid }),
});

/**
 * One gateway call with telemetry. Returns null on budget exhaustion or any gateway failure, so callers
 * apply their documented fallback and nothing downstream can mistake a failure for evidence.
 */
export async function runAgent<S extends z.ZodType<{ confidence: number }>>(
  env: Env,
  scope: AgentScope,
  call: AgentCall<S>,
): Promise<z.output<S> | null> {
  const admitted = await admit(env, scope, call);
  if (admitted === null) return null;
  const traceId = env.newId();
  const res = await env.gateway.call(gatewayInput(admitted, traceId, scope));
  return settle(env, scope, call, traceId, res);
}

/** The target that actually answered a call (D-16c): read from the gateway's run record, never from the request. */
export interface AnsweringRun {
  provider: string;
  model: string;
  traceId: string;
}

/**
 * Like `runAgent`, but also returns which provider and model answered (C-6), for evidence that must come from
 * different providers. Null on budget exhaustion or any gateway failure (including `no_targets` when every target is
 * avoided), exactly as `runAgent`.
 */
export async function runAgentWithRun<S extends z.ZodType<{ confidence: number }>>(
  env: Env,
  scope: Scope,
  call: AgentCall<S>,
): Promise<{ output: z.output<S>; run: AnsweringRun } | null> {
  const admitted = await admit(env, scope, call);
  if (admitted === null) return null;
  const traceId = env.newId();
  const res = await env.gateway.call(gatewayInput(admitted, traceId, scope));
  const output = await settle(env, scope, call, traceId, res);
  if (output === null || !res.ok) return null;
  return { output, run: { provider: res.run.provider, model: res.run.model, traceId } };
}

/** Where the prose of a streamed reply goes. `onText` receives only new text; `onDiscard` retracts all of it. */
export interface ProseSink {
  onText(delta: string): void;
  onDiscard(): void;
  /** When aborted (the student left), streaming stops and the caller must not persist anything. */
  signal?: AbortSignal | undefined;
}

/** Path of the student-facing prose inside every Teacher reply (the 03 contract: `result.explanation`). */
const PROSE_PATH = ["result", "explanation"] as const;

/**
 * Like `runAgent`, but streams the prose field to `sink` while the reply is still arriving. The result is still
 * the complete, schema-validated reply (or null), so the caller validates and persists exactly as before.
 * Without a streaming gateway, or when no streaming target can serve the call before any text was shown, it
 * falls back to the ordinary call. Once text has been shown and the reply then fails, `onDiscard` is called
 * and null is returned.
 */
export async function runAgentStreaming<S extends z.ZodType<{ confidence: number }>>(
  env: Env,
  scope: Scope,
  call: AgentCall<S>,
  sink: ProseSink,
): Promise<z.output<S> | null> {
  const gateway = env.gateway;
  if (gateway.stream === undefined) return runAgent(env, scope, call);
  const admitted = await admit(env, scope, call);
  if (admitted === null) return null;
  const traceId = env.newId();
  const extractor = createStringFieldExtractor(PROSE_PATH);
  const s = gateway.stream(gatewayInput(admitted, traceId, scope));
  let shown = false;
  try {
    for await (const delta of s.deltas) {
      if (sink.signal?.aborted === true) break; // leaving the loop calls return() on the stream
      const text = extractor.push(delta);
      if (text === "") continue;
      shown = true;
      sink.onText(text);
    }
  } catch (e) {
    // The gateway also settles `result` as stream_failed; anything else is a bug in the sink, not the model.
    if (!(e instanceof GatewayStreamError)) throw e;
  }
  const res = await s.result;
  const output = await settle(env, scope, call, traceId, res);
  if (output !== null) return output;
  if (sink.signal?.aborted === true) return null;
  if (shown) {
    sink.onDiscard();
    return null;
  }
  // Nothing reached the screen: a target that cannot stream (or a failed stream) must not cost the student the
  // reply, so try the ordinary path, which fails over across every target of the tier.
  // The fallback is a second model call, so it is budgeted like one.
  const again = await admit(env, scope, call);
  if (again === null) return null;
  const fallbackTrace = env.newId();
  const plain = await env.gateway.call(gatewayInput(again, fallbackTrace, scope));
  return settle(env, scope, call, fallbackTrace, plain);
}
