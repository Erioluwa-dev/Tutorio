import type { CallInput, CallResult, RunRecord } from "@tutorio/ai";
import type { z } from "zod";
import type { LlmGateway } from "../types";

/**
 * Test helper (not exported from the package): a scripted gateway whose replies say which provider answered, so the
 * provider-identity rules (D-16c) can be exercised. By default it honours `avoid` like the real gateway: a step whose
 * provider is avoided is not used and the call fails with `no_targets`. With `honourAvoid: false` it lands where the
 * script says, which is how a test makes two solves come back from one provider.
 */
export type KeyStep = { out: unknown; provider: string; model?: string; tokens?: number } | "fail";

export interface KeyRecordedCall {
  role: string;
  tier: string;
  system: string;
  user: string;
  avoid: readonly { provider: string; model?: string }[];
}

export const contractOf = (result: unknown, confidence = 0.9): unknown => ({ result, evidence: [], confidence, identified_uncertainties: [], recommended_next_action: null });

export function createKeyGateway(opts: { honourAvoid?: boolean; onRun?: (run: RunRecord) => void } = {}) {
  const scripts = new Map<string, KeyStep[]>();
  const calls: KeyRecordedCall[] = [];
  const honour = opts.honourAvoid ?? true;

  const run = (input: CallInput<z.ZodType>, provider: string, model: string, status: RunRecord["status"], tokens: number): RunRecord => ({
    traceId: input.traceId,
    role: input.role,
    tier: input.tier,
    provider,
    model,
    status,
    latencyMs: 1,
    tokensIn: Math.floor(tokens / 2),
    tokensOut: tokens - Math.floor(tokens / 2),
    costEstimate: 0,
  });

  const gateway: LlmGateway = {
    call<T extends z.ZodType>(input: CallInput<T>): Promise<CallResult<z.output<T>>> {
      const avoid = input.avoid ?? [];
      calls.push({ role: input.role, tier: input.tier, system: input.system, user: input.user, avoid });
      const queue = scripts.get(input.role) ?? [];
      const next = queue[0];
      if (next !== undefined && next !== "fail" && honour && avoid.some((a) => a.provider === next.provider)) {
        return Promise.resolve({ ok: false, error: { code: "no_targets", message: "every target is avoided" }, runs: [] });
      }
      queue.shift();
      if (next === undefined || next === "fail") {
        const r = run(input, "fake", "fake-model", "failed", 0);
        opts.onRun?.(r);
        return Promise.resolve({ ok: false, error: { code: "all_failed", message: "scripted failure" }, runs: [r] });
      }
      const parsed = input.schema.safeParse(next.out);
      if (!parsed.success) throw new Error(`scripted output for ${input.role} does not match its schema`);
      const r = run(input, next.provider, next.model ?? `${next.provider}-model`, "succeeded", next.tokens ?? 100);
      opts.onRun?.(r);
      return Promise.resolve({ ok: true, output: parsed.data, run: r });
    },
  };

  return {
    gateway,
    calls,
    script(role: string, ...steps: KeyStep[]): void {
      scripts.set(role, [...(scripts.get(role) ?? []), ...steps]);
    },
    callsFor: (role: string): KeyRecordedCall[] => calls.filter((c) => c.role === role),
    pending: (role: string): number => scripts.get(role)?.length ?? 0,
  };
}
