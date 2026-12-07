import { and, asc, eq, gt } from "drizzle-orm";
import { assertCountsOnly, toJobEventRow, type JobEventRow, type RunEvent } from "@tutorio/core";
import type { Db } from "../client";
import { jobEvent } from "../schema/job-events";
import { job } from "../schema/jobs";

export interface StoredJobEvent extends JobEventRow {
  seq: number;
}

/**
 * Appends one event to a job the user owns. Takes a full run event and drops its Dev Mode fields, then checks the
 * row holds counts only. Returns false (and writes nothing) when the job is not this user's.
 */
export async function appendJobEvent(db: Db, userId: string, jobId: string, event: RunEvent | JobEventRow): Promise<boolean> {
  const row = toJobEventRow(event);
  assertCountsOnly(row);
  const [owned] = await db.select({ id: job.id }).from(job).where(and(eq(job.id, jobId), eq(job.userId, userId)));
  if (owned === undefined) return false;
  await db.insert(jobEvent).values({ ...row, jobId, userId });
  return true;
}

const toStored = (r: typeof jobEvent.$inferSelect): StoredJobEvent => ({
  seq: r.seq,
  runId: r.runId,
  parentId: r.parentId,
  kind: r.kind,
  stage: r.stage,
  state: r.state,
  counts: r.counts,
  startedAt: r.startedAt,
  finishedAt: r.finishedAt,
});

/** The job's events after `afterSeq`, oldest first; empty for a job that is not this user's. */
export async function listJobEvents(db: Db, userId: string, jobId: string, afterSeq = 0, limit = 500): Promise<StoredJobEvent[]> {
  const rows = await db
    .select()
    .from(jobEvent)
    .where(and(eq(jobEvent.jobId, jobId), eq(jobEvent.userId, userId), gt(jobEvent.seq, afterSeq)))
    .orderBy(asc(jobEvent.seq))
    .limit(limit);
  return rows.map(toStored);
}

/**
 * Any job's events, for the admin trace. It does not check ownership: the caller must have checked the admin role on the
 * server before calling it, and must never expose it to a student's request.
 */
export async function listJobEventsForReview(db: Db, jobId: string, limit = 500): Promise<StoredJobEvent[]> {
  const rows = await db.select().from(jobEvent).where(eq(jobEvent.jobId, jobId)).orderBy(asc(jobEvent.seq)).limit(limit);
  return rows.map(toStored);
}

/** Who owns a job and whether it has ended and why it failed (an error code), for the route's 403 versus 404; null when no such job. */
export async function getJobOwner(db: Db, jobId: string): Promise<{ userId: string | null; status: string; lastError: string | null } | null> {
  const [row] = await db.select({ userId: job.userId, status: job.status, lastError: job.lastError }).from(job).where(eq(job.id, jobId));
  return row ?? null;
}
