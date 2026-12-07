import { finishJobCredits, releaseEndedHolds, startJobCredits, withJobCredits } from "./credits";
import { claimJobs, claimSweep, completeJob, enqueueJob, failJob, type Db, type JobRow, type NewJob } from "@tutorio/db";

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

  /** Runs one claimed job. A handler that throws is a retryable failure; its message is never stored. */
  async function runOne(row: JobRow, ctx: JobContext): Promise<boolean> {
    const handler = opts.handlers[row.kind];
    let outcome: JobOutcome;
    // A student's job holds credits before any model call; one that does not fit never starts (A-008).
    const credits = handler === undefined ? ({ ok: true, start: null } as const) : await startJobCredits(db, row, now());
    if (!credits.ok) {
      // The "Limited" screen reads the shortfall and time from the ledger (`limitedFor`); the job row keeps only the code.
      await failJob(db, row.id, "credits_limited", now(), null, row.attempts);
      return false;
    }
    if (handler === undefined) outcome = { ok: false, code: "no_handler", retry: false };
    else {
      try {
        const start = credits.start;
        outcome = await (start === null ? handler(row, ctx) : withJobCredits({ ...start, now }, () => handler(row, ctx)));
      } catch {
        outcome = { ok: false, code: "handler_threw", retry: true };
      }
    }
    if (outcome.ok && "continueAfterMs" in outcome) {
      return true;
    }
    let ended = true;
    if (outcome.ok) {
      await completeJob(db, row.id, outcome.result ?? null, now(), row.attempts);
    } else if (outcome.retry && row.attempts < row.maxAttempts) {
      await failJob(db, row.id, outcome.code, now(), outcome.retryInMs ?? backoffFor(row.attempts), row.attempts);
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
