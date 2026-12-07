import { and, desc, eq, gt, inArray, lte, or, sql } from "drizzle-orm";
import type { Db } from "../client";
import { job, jobSweepState } from "../schema/jobs";
import { newId } from "./ids";

export type JobRow = typeof job.$inferSelect;

export interface NewJob {
  kind: string;
  dedupeKey?: string;
  payload?: Record<string, unknown>;
  userId?: string;
  runAfter?: Date;
  maxAttempts?: number;
}

const LIVE = ["queued", "running"] as const;

/** The queued or running job for a dedupe key, if any. */
export async function getLiveJob(db: Db, kind: string, dedupeKey: string): Promise<JobRow | null> {
  const [row] = await db
    .select()
    .from(job)
    .where(and(eq(job.kind, kind), eq(job.dedupeKey, dedupeKey), inArray(job.status, [...LIVE])));
  return row ?? null;
}

/** The newest job for a dedupe key in any status. */
export async function getLatestJob(db: Db, kind: string, dedupeKey: string): Promise<JobRow | null> {
  const [row] = await db
    .select()
    .from(job)
    .where(and(eq(job.kind, kind), eq(job.dedupeKey, dedupeKey)))
    .orderBy(desc(job.createdAt), desc(job.id))
    .limit(1);
  return row ?? null;
}

/** With a dedupe key, a second request while one is queued or running returns the live job and creates nothing. */
export async function enqueueJob(db: Db, input: NewJob, now: Date): Promise<{ id: string; created: boolean }> {
  for (let attempt = 0; attempt < 3; attempt++) {
    const id = newId();
    const inserted = await db
      .insert(job)
      .values({
        id,
        kind: input.kind,
        dedupeKey: input.dedupeKey ?? null,
        payload: input.payload ?? {},
        userId: input.userId ?? null,
        runAfter: input.runAfter ?? now,
        ...(input.maxAttempts !== undefined && { maxAttempts: input.maxAttempts }),
        createdAt: now,
        updatedAt: now,
      })
      .onConflictDoNothing()
      .returning({ id: job.id });
    if (inserted.length > 0) return { id, created: true };
    if (input.dedupeKey === undefined) continue;
    const live = await getLiveJob(db, input.kind, input.dedupeKey);
    if (live !== null) return { id: live.id, created: false };
    // The live job finished between the conflict and the lookup: try to insert again.
  }
  throw new Error("could not enqueue job");
}

/**
 * Takes up to `limit` due jobs of the given kinds, marks them running and leases them. A running job whose lease has
 * expired is taken again, unless it has used all its attempts, in which case it is failed instead.
 */
export async function claimJobs(db: Db, opts: { kinds: readonly string[]; limit: number; now: Date; leaseMs: number }): Promise<JobRow[]> {
  if (opts.kinds.length === 0 || opts.limit <= 0) return [];
  return db.transaction(async (tx) => {
    const due = await tx
      .select()
      .from(job)
      .where(
        and(
          inArray(job.kind, [...opts.kinds]),
          lte(job.runAfter, opts.now),
          or(eq(job.status, "queued"), and(eq(job.status, "running"), lte(job.lockedUntil, opts.now))),
        ),
      )
      .orderBy(job.runAfter, job.createdAt)
      .limit(opts.limit)
      .for("update", { skipLocked: true });
    const claimed: JobRow[] = [];
    for (const row of due) {
      if (row.status === "running" && row.attempts >= row.maxAttempts) {
        await tx.update(job).set({ status: "failed", lastError: "lease_expired", lockedUntil: null, updatedAt: opts.now }).where(eq(job.id, row.id));
        continue;
      }
      const [updated] = await tx
        .update(job)
        .set({ status: "running", attempts: row.attempts + 1, lockedUntil: new Date(opts.now.getTime() + opts.leaseMs), updatedAt: opts.now })
        .where(eq(job.id, row.id))
        .returning();
      if (updated !== undefined) claimed.push(updated);
    }
    return claimed;
  });
}

function runningAttempt(id: string, attempt?: number) {
  return and(eq(job.id, id), eq(job.status, "running"), attempt === undefined ? undefined : eq(job.attempts, attempt));
}

/** Inside a transaction, lock the current claim before writing a job's effects. */
export async function lockJobAttempt(db: Db, claim: Pick<JobRow, "id" | "attempts">): Promise<boolean> {
  const [row] = await db.select({ id: job.id }).from(job).where(runningAttempt(claim.id, claim.attempts)).for("update");
  return row !== undefined;
}

/** Locks a running claim only while its lease is live, for workers that checkpoint work inside the same transaction. */
export async function lockJobLease(db: Db, claim: Pick<JobRow, "id" | "attempts">, now: Date): Promise<boolean> {
  const [row] = await db.select({ id: job.id }).from(job)
    .where(and(runningAttempt(claim.id, claim.attempts), gt(job.lockedUntil, now))).for("update");
  return row !== undefined;
}

export async function completeJob(db: Db, id: string, result: Record<string, unknown> | null, now: Date, attempt?: number): Promise<void> {
  await db
    .update(job)
    .set({ status: "succeeded", result, lockedUntil: null, lastError: null, updatedAt: now })
    .where(runningAttempt(id, attempt));
}

/** Atomically checkpoints page effects and requeues the same job, keeping continuation claims fenced. */
export async function checkpointAndContinueJobTx(
  tx: Db,
  claim: Pick<JobRow, "id" | "attempts">,
  payload: Record<string, unknown>,
  now: Date,
  delayMs = 60_000,
): Promise<boolean> {
  const [row] = await tx.update(job).set({
    payload, status: "queued", lockedUntil: null, runAfter: new Date(now.getTime() + delayMs),
    updatedAt: now, maxAttempts: sql`${job.maxAttempts} + 1`,
  }).where(runningAttempt(claim.id, claim.attempts)).returning({ id: job.id });
  return row !== undefined;
}

/** `retryInMs` null: the job fails for good. Otherwise it is queued again after that delay. `code` is a code, never content. */
export async function failJob(db: Db, id: string, code: string, now: Date, retryInMs: number | null, attempt?: number): Promise<void> {
  await db
    .update(job)
    .set(
      retryInMs === null
        ? { status: "failed", lastError: code, lockedUntil: null, updatedAt: now }
        : { status: "queued", lastError: code, lockedUntil: null, runAfter: new Date(now.getTime() + retryInMs), updatedAt: now },
    )
    .where(runningAttempt(id, attempt));
}

/**
 * Puts a running job back in the queue for `delayMs` without spending an attempt (A-009: the providers are out of quota
 * or money, which is not the job's fault). Like a continuation it raises `maxAttempts` by one instead of lowering
 * `attempts`, so a stale worker's attempt number can never match a later claim. `code` is a code, never content.
 */
export async function pauseJob(db: Db, id: string, code: string, now: Date, delayMs: number, attempt?: number): Promise<void> {
  await db
    .update(job)
    .set({ status: "queued", lastError: code, lockedUntil: null, runAfter: new Date(now.getTime() + delayMs), maxAttempts: sql`${job.maxAttempts} + 1`, updatedAt: now })
    .where(runningAttempt(id, attempt));
}

/** Cancels a job that has not finished. */
export async function cancelJob(db: Db, id: string, now: Date): Promise<void> {
  await db
    .update(job)
    .set({ status: "cancelled", lockedUntil: null, updatedAt: now })
    .where(and(eq(job.id, id), inArray(job.status, [...LIVE])));
}

/** A student's own job; another student's id reads as missing. */
export async function getUserJob(db: Db, userId: string, id: string): Promise<JobRow | null> {
  const [row] = await db.select().from(job).where(and(eq(job.id, id), eq(job.userId, userId)));
  return row ?? null;
}

/** True for exactly one caller per interval: the one that moved the sweep's last-run time forward. */
export async function claimSweep(db: Db, name: string, everyMs: number, now: Date): Promise<boolean> {
  const cutoff = new Date(now.getTime() - everyMs);
  const inserted = await db.insert(jobSweepState).values({ name, lastRunAt: now }).onConflictDoNothing().returning({ name: jobSweepState.name });
  if (inserted.length > 0) return true;
  const moved = await db
    .update(jobSweepState)
    .set({ lastRunAt: now })
    .where(and(eq(jobSweepState.name, name), lte(jobSweepState.lastRunAt, cutoff)))
    .returning({ name: jobSweepState.name });
  return moved.length > 0;
}

