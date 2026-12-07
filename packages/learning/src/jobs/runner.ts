import { MAX_PAUSES, pauseCode, pausedFor, pausesIn, watchProviders } from "./provider-pause";
import { finishJobCredits, releaseEndedHolds, startJobCredits, withJobCredits } from "./credits";
import { appendJobEvent, claimJobs, claimSweep, completeJob, enqueueJob, failJob, pauseJob, type Db, type JobRow, type NewJob } from "@tutorio/db";

export type JobOutcome =
  | { ok: true; result?: Record<string, unknown> }
  | { ok: true; continueAfterMs: number; result?: Record<string, unknown> }
  | { ok: false; code: string; retry: boolean; retryInMs?: number };

export interface JobContext {
  db: Db;
  now: () => Date;
  remainingBudgetMs?: () => number;
  enqueue(input: NewJob): Promise<{ id: string; created: boolean }>;
}

export type JobHandler = (job: JobRow, ctx: JobContext) => Promise<JobOutcome>;

export interface JobSweep {
  name: string;
  everyMs: number;
  /** Returns how many jobs it enqueued. */
  run(ctx: JobContext): Promise<number>;
}

/** Delays before the 2nd, 3rd and 4th attempt: 1 minute, 10 minutes, 1 hour. */
export const BACKOFF_MS = [60_000, 600_000, 3_600_000] as const;
const DEFAULT_LEASE_MS = 5 * 60_000;

/** The delay after the `attemptsSoFar`-th attempt failed (1-based). */
export function backoffFor(attemptsSoFar: number): number {
  const i = Math.min(Math.max(attemptsSoFar, 1), BACKOFF_MS.length) - 1;
  return BACKOFF_MS[i] ?? 3_600_000;
}

export function createJobRunner(opts: {
  db: Db;
  now: () => Date;
  handlers: Readonly<Record<string, JobHandler>>;
  sweeps?: readonly JobSweep[];
  leaseMs?: number;
}): { tick(o: { limit: number; budgetMs: number }): Promise<{ ran: number; failed: number; swept: number }> } {
  const { db, now } = opts;
  const leaseMs = opts.leaseMs ?? DEFAULT_LEASE_MS;
  const baseContext = { db, now, enqueue: (input: NewJob) => enqueueJob(db, input, now()) };
  const kinds = Object.keys(opts.handlers);

  /** Records why a job was refused: counts only (the shortfall), written for its owner. A lost row never changes the refusal. */
  async function refuse(row: JobRow, shortfall: number): Promise<void> {
    const at = now();
    if (row.userId !== null) {
      try {
        await appendJobEvent(db, row.userId, row.id, { runId: crypto.randomUUID(), parentId: null, kind: "stage", stage: "credits", state: "failed", counts: { done: 0, total: shortfall }, startedAt: at, finishedAt: at });
      } catch (error) {
        console.error(JSON.stringify({ event: "jobs.refusal_event_failed", jobId: row.id, error: error instanceof Error ? error.name : "unknown" }));
      }
    }
    await failJob(db, row.id, "credits_limited", at, null, row.attempts);
  }

  /** A job whose credit check hit a database error: failed with a retryable code, so it runs again after a back-off. */
  async function failedBeforeStart(row: JobRow): Promise<boolean> {
    try {
      const retry = row.attempts < row.maxAttempts;
      await failJob(db, row.id, "credits_unavailable", now(), retry ? backoffFor(row.attempts) : null, row.attempts);
    } catch (error) {
      // Still down: the lease runs out and the job is claimed again.
      console.error(JSON.stringify({ event: "jobs.credit_check_failed", jobId: row.id, error: error instanceof Error ? error.name : "unknown" }));
    }
    return false;
  }

  /**
   * Every provider is out of quota or money, so the job waits instead of failing (A-009): it is queued again with a growing
   * delay, no attempt is spent, and its credit hold is released so the student is not charged while it waits (it takes a
   * new hold when it resumes). The student's event carries counts only: how many pauses in a row, and the wait in minutes.
   */
  async function pause(row: JobRow): Promise<void> {
    const at = now();
    const n = pausesIn(row.lastError) + 1;
    const waitMs = pausedFor(n);
    await pauseJob(db, row.id, pauseCode(n), at, waitMs, row.attempts);
    if (row.userId === null) return;
    await finishJobCredits(db, row.userId, row.id, at);
    try {
      await appendJobEvent(db, row.userId, row.id, { runId: crypto.randomUUID(), parentId: null, kind: "stage", stage: "provider", state: "paused", counts: { done: n, total: Math.round(waitMs / 60_000) }, startedAt: at, finishedAt: at });
    } catch (error) {
      // The notice is for the student's screen; losing it must not undo the pause.
      console.error(JSON.stringify({ event: "jobs.pause_event_failed", jobId: row.id, error: error instanceof Error ? error.name : "unknown" }));
    }
  }

  /** The provider stayed out for MAX_PAUSES pauses in a row (about a day): fail the job, release its hold, tell the student with counts only. */
  async function stopExhausted(row: JobRow): Promise<void> {
    const at = now();
    await failJob(db, row.id, "provider_exhausted", at, null, row.attempts);
    if (row.userId === null) return;
    await finishJobCredits(db, row.userId, row.id, at);
    try {
      await appendJobEvent(db, row.userId, row.id, { runId: crypto.randomUUID(), parentId: null, kind: "stage", stage: "provider", state: "failed", counts: { done: pausesIn(row.lastError), total: MAX_PAUSES }, startedAt: at, finishedAt: at });
    } catch (error) {
      console.error(JSON.stringify({ event: "jobs.stop_event_failed", jobId: row.id, error: error instanceof Error ? error.name : "unknown" }));
    }
  }

  /** Runs one claimed job. A handler that throws is a retryable failure; its message is never stored. */
  async function runOne(row: JobRow, ctx: JobContext): Promise<boolean> {
    const handler = opts.handlers[row.kind];
    let outcome: JobOutcome;
    // A student's job holds credits before any model call; one that does not fit never starts (A-008).
    let credits: Awaited<ReturnType<typeof startJobCredits>> = { ok: true, start: null };
    if (handler !== undefined) {
      try {
        credits = await startJobCredits(db, row, now());
      } catch {
        // The ledger could not be read or written: this job tries again later and the rest of the batch carries on.
        return failedBeforeStart(row);
      }
    }
    if (!credits.ok) {
      // The job stays failed (not re-queued); the student is told when credits free up (`limitedFor`, the SSE end frame).
      await refuse(row, credits.shortfall);
      return false;
    }
    if (handler === undefined) outcome = { ok: false, code: "no_handler", retry: false };
    else {
      const start = credits.start;
      const watched = await watchProviders(async (): Promise<JobOutcome> => {
        try {
          return await (start === null ? handler(row, ctx) : withJobCredits({ ...start, now }, () => handler(row, ctx)));
        } catch {
          return { ok: false, code: "handler_threw", retry: true };
        }
      });
      outcome = watched.value;
      // A handler that carried on past the outage (a fallback it chose) is finished; one that failed because of it waits.
      // Only a retryable failure waits; a `retry: false` failure keeps failing normally. After MAX_PAUSES in a row the job stops.
      if (watched.exhausted && !outcome.ok && outcome.retry) {
        if (pausesIn(row.lastError) < MAX_PAUSES) {
          await pause(row);
          return true;
        }
        await stopExhausted(row);
        return false;
      }
    }
    if (outcome.ok && "continueAfterMs" in outcome) {
      return true;
    }
    let ended = true;
    if (outcome.ok) {
      await completeJob(db, row.id, outcome.result ?? null, now(), row.attempts);
    } else if (outcome.retry && row.attempts < row.maxAttempts) {
      await failJob(db, row.id, outcome.code, now(), outcome.retryInMs ?? backoffFor(row.attempts - pausesIn(row.lastError)), row.attempts);
      ended = false; // it runs again under the same hold
    } else {
      await failJob(db, row.id, outcome.code, now(), null, row.attempts);
    }
    if (ended && row.userId !== null) await finishJobCredits(db, row.userId, row.id, now());
    return outcome.ok;
  }

  return {
    async tick({ limit, budgetMs }) {
      const started = now().getTime();
      const deadline = started + budgetMs;
      const ctx: JobContext = { ...baseContext, remainingBudgetMs: () => Math.max(0, deadline - now().getTime()) };
      let ran = 0;
      let failed = 0;
      let swept = 0;
      for (const sweep of opts.sweeps ?? []) {
        if (!(await claimSweep(db, sweep.name, sweep.everyMs, now()))) continue;
        try {
          swept += await sweep.run(ctx);
        } catch {
          // A sweep that throws is tried again at its next interval.
        }
      }
      // Jobs cancelled or timed out never reach `runOne`'s end, so their holds are released here.
      await releaseEndedHolds(db, now());
      while (ran < limit && now().getTime() - started < budgetMs) {
        const claimed = await claimJobs(db, { kinds, limit: Math.min(limit - ran, 5), now: now(), leaseMs });
        if (claimed.length === 0) break;
        const results = await Promise.all(claimed.map((row) => runOne(row, ctx)));
        ran += claimed.length;
        failed += results.filter((r) => !r).length;
      }
      return { ran, failed, swept };
    },
  };
}
