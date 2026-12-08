import type { CallInput, CallResult, RunRecord } from "@tutorio/ai";
import type { z } from "zod";
import type { LlmGateway } from "./types";

export type ScriptStep = { out: unknown; failedBefore?: number } | "fail";

export interface RecordedCall {
  role: string;
  tier: string;
  traceId: string;
  system: string;
  user: string;
  /** What the caller asked for; absent means the call did not set one (Auto). */
  thinkingLevel: string | undefined;
}

/** Wraps a payload in the 03 agent contract. */
export const agentOutput = (result: unknown, confidence = 0.9): unknown => ({
  result,
  evidence: [],
  confidence,
  identified_uncertainties: [],
  recommended_next_action: null,
});

/**
 * Scripted gateway: each role has a queue of outputs. An unscripted call fails like an outage, which is
 * exactly what the fallback tests need and keeps accidental extra LLM calls visible through `calls`.
 */
export function createFakeGateway(onRun?: (run: RunRecord) => void) {
  const scripts = new Map<string, ScriptStep[]>();
  const calls: RecordedCall[] = [];

  const record = (input: CallInput<z.ZodType>, status: RunRecord["status"], error?: string): RunRecord => ({
    traceId: input.traceId,
    role: input.role,
    tier: input.tier,
    provider: "fake",
    model: "fake-model",
    status,
    latencyMs: 1,
    tokensIn: 10,
    tokensOut: 5,
    costEstimate: 0,
    ...(error !== undefined && { error }),
  });

  function callSync<T extends z.ZodType>(input: CallInput<T>): CallResult<z.output<T>> {
    calls.push({ role: input.role, tier: input.tier, traceId: input.traceId, system: input.system, user: input.user, thinkingLevel: input.thinkingLevel });
    const next = scripts.get(input.role)?.shift();
    const failedRuns: RunRecord[] = [];
    const fail = (): CallResult<z.output<T>> => ({
      ok: false,
      error: { code: "all_failed", message: "scripted failure" },
      runs: failedRuns,
    });
    if (next === undefined || next === "fail") {
      failedRuns.push(record(input, "failed", "scripted"));
      for (const r of failedRuns) onRun?.(r);
      return fail();
    }
    for (let i = 0; i < (next.failedBefore ?? 0); i++) {
      const r = record(input, "failed", "scripted");
      failedRuns.push(r);
      onRun?.(r);
    }
    const parsed = input.schema.safeParse(next.out);
    if (!parsed.success) throw new Error(`scripted output for ${input.role} does not match its schema`);
    const run = record(input, "succeeded");
    onRun?.(run);
    return { ok: true, output: parsed.data, run };
  }

  const gateway: LlmGateway = {
    call: <T extends z.ZodType>(input: CallInput<T>): Promise<CallResult<z.output<T>>> => Promise.resolve(callSync(input)),
  };

  return {
    gateway,
    calls,
    script(role: string, ...steps: ScriptStep[]): void {
      scripts.set(role, [...(scripts.get(role) ?? []), ...steps]);
    },
    callsFor: (role: string): RecordedCall[] => calls.filter((c) => c.role === role),
  };
}
