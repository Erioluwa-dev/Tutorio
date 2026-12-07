import type { RunCounts, RunEvent } from "@tutorio/core";

/**
 * Where a piece of work reports its steps (D-39). The web job handler gives one that writes `job_event` rows; Dev Mode
 * gives one that prints. Work without a trace behaves exactly as before.
 */
export interface RunTrace {
  emit(event: RunEvent): Promise<void>;
  now(): Date;
  newId(): string;
  /** Told when `emit` fails: a progress row that could not be written must never fail the work it describes. */
  onError(error: unknown): void;
}

/** How a finished stage counts: `passed` of `total` (total defaults to what was announced); `ok: false` marks the stage failed. */
export interface StageTally {
  passed: number;
  total?: number;
  failed?: number;
  ok?: boolean;
}

async function safeEmit(trace: RunTrace, event: RunEvent): Promise<void> {
  try {
    await trace.emit(event);
  } catch (error) {
    trace.onError(error);
  }
}

/**
 * Runs one stage and reports it: a `running` event first, then `succeeded` (or `failed`) with counts. The callback is given the step's id so work inside it can nest under it. Counts only: the
 * callback's value is read by `tally` and never copied into an event.
 */
export async function emitStage<T>(
  trace: RunTrace | undefined,
  stage: string,
  total: number,
  run: (runId: string) => Promise<T>,
  tally: (value: T) => StageTally,
  parentId: string | null = null,
): Promise<T> {
  // Without a trace there is no step to nest under, so the callback gets an empty id it cannot use for an event.
  if (trace === undefined) return run("");
  const runId = trace.newId();
  const startedAt = trace.now();
  const event = (state: RunEvent["state"], counts: RunCounts, finishedAt: Date | null): RunEvent => ({ runId, parentId, kind: "stage", stage, state, counts, startedAt, finishedAt });
  await safeEmit(trace, event("running", { done: 0, total }, null));
  let value: T;
  try {
    value = await run(runId);
  } catch (error) {
    await safeEmit(trace, event("failed", { done: 0, total }, trace.now()));
    throw error;
  }
  const t = tally(value);
  const done = t.total ?? total;
  const counts: RunCounts = { done, total: done, passed: t.passed, failed: t.failed ?? Math.max(0, done - t.passed) };
  await safeEmit(trace, event(t.ok === false ? "failed" : "succeeded", counts, trace.now()));
  return value;
}
