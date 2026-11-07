import type { CallResult, RunRecord } from "@tutorio/ai";
import { insertAgentRun, type Db } from "@tutorio/db";
import type { RunBuffer } from "./env";

/** Who a batch of provider attempts belongs to. `inputReference` is an opaque id, never prompt or answer text. */
export interface RunOwner {
  sessionId: string | null;
  userId: string;
  traceId: string;
  inputReference?: string | undefined;
}

/**
 * Every provider attempt behind one gateway result: the buffered `onRun` records when there are any (they include
 * failed attempts before the final one), else the result's own.
 */
export function attemptsOf(runs: RunBuffer | undefined, traceId: string, res: CallResult<unknown>): RunRecord[] {
  const buffered = runs?.take(traceId) ?? [];
  return buffered.length > 0 ? buffered : res.ok ? [res.run] : res.runs;
}

/**
 * Writes one agent_run per attempt (ids, counts and status; never prompts). A failed insert is skipped:
 * telemetry must never break a request. `output` is stored only on the attempt that succeeded.
 */
export async function recordRuns(
  db: Db,
  owner: RunOwner,
  records: readonly RunRecord[],
  output: { confidence: number } | null = null,
): Promise<void> {
  for (const r of records) {
    const succeeded = r.status === "succeeded" && output !== null;
    try {
      await insertAgentRun(db, {
        sessionId: owner.sessionId,
        userId: owner.userId,
        traceId: owner.traceId,
        role: r.role,
        tier: r.tier,
        provider: r.provider,
        model: r.model,
        status: r.status,
        ...(owner.inputReference !== undefined && { inputReference: owner.inputReference }),
        latencyMs: r.latencyMs,
        tokensIn: r.tokensIn,
        tokensOut: r.tokensOut,
        costEstimate: r.costEstimate,
        ...(succeeded && { output, confidence: output.confidence }),
      });
    } catch {
      /* telemetry must never break a request */
    }
  }
}
