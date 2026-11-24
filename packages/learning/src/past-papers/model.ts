import type { z } from "zod";
import type { Env, Scope } from "../env";
import { attemptsOf, recordRuns } from "../run-telemetry";

/**
 * One gateway call for past-paper work, under the scope's call and token budget. Like the materials service, it
 * records the run (ids, counts and status) but not the model's output: the output is the student's own paper, and
 * `agent_run` rows survive the deletion of a file, so nothing extracted from it may be copied there (D-21).
 * Null on budget exhaustion or any gateway failure: no evidence, no state change.
 */
export async function callPaperModel<S extends z.ZodType>(
  env: Env,
  scope: Scope,
  call: { tier: "fast" | "standard" | "reasoning"; role: string; system: string; user: string; schema: S; inputReference: string },
): Promise<z.output<S> | null> {
  const spend = scope.spend;
  if (spend !== undefined && (spend.tokens >= spend.maxTokens || spend.calls >= spend.maxCalls)) {
    scope.budgetExceeded = true;
    return null;
  }
  if (spend !== undefined) spend.calls += 1;
  const traceId = env.newId();
  const res = await env.gateway.call({ tier: call.tier, role: call.role, system: call.system, user: call.user, schema: call.schema, traceId });
  const records = attemptsOf(env.runs, traceId, res);
  if (spend !== undefined) for (const r of records) spend.tokens += r.tokensIn + r.tokensOut;
  await recordRuns(env.db, { sessionId: null, userId: scope.userId, traceId, inputReference: call.inputReference }, records, null, env.onTelemetryError);
  return res.ok ? res.output : null;
}
