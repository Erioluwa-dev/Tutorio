import { alias } from "drizzle-orm/pg-core";
import { and, asc, desc, eq, gt, inArray, lte, notExists, sql } from "drizzle-orm";
import { CREDIT_WINDOWS, canSpend, creditWindows, type CreditEvent, type CreditWindow } from "@tutorio/core";
import type { Db } from "../client";
import { creditEvent } from "../schema/credit-events";
import { job } from "../schema/jobs";

/** The longest window; nothing older than this can change any window's numbers. */
const LONGEST_WINDOW_MS = Math.max(...CREDIT_WINDOWS.map((w) => w.ms));

export type NewCreditEvent =
  /** A hold. `jobId` is information only; it must be this user's job when given. */
  | { kind: "hold"; credits: number; jobId?: string | null }
  /** A charge or release settles the hold `holdId`, which must be this user's hold. */
  | { kind: "charge" | "release"; credits: number; holdId: number };

/**
 * Appends one ledger entry for the user and returns its id, or null (writing nothing) when `jobId` is not this user's
 * job or `holdId` is not a hold of this user. A charge or release takes its job from the hold it names.
 * Credits must be a whole number of 0 or more; the table checks it too.
 */
export async function recordCreditEvent(db: Db, userId: string, entry: NewCreditEvent, now: Date = new Date()): Promise<number | null> {
  if (!Number.isInteger(entry.credits) || entry.credits < 0) throw new Error(`recordCreditEvent: credits must be a whole number of 0 or more, got ${String(entry.credits)}`);
  let jobId: string | null = null;
  let holdId: number | null = null;
  if (entry.kind === "hold") {
    jobId = entry.jobId ?? null;
    if (jobId !== null) {
      const [owned] = await db.select({ id: job.id }).from(job).where(and(eq(job.id, jobId), eq(job.userId, userId)));
      if (owned === undefined) return null;
    }
  } else {
    const [held] = await db
      .select({ id: creditEvent.id, jobId: creditEvent.jobId })
      .from(creditEvent)
      .where(and(eq(creditEvent.id, entry.holdId), eq(creditEvent.userId, userId), eq(creditEvent.kind, "hold")));
    if (held === undefined) return null;
    holdId = held.id;
    jobId = held.jobId;
  }
  const insert = db.insert(creditEvent).values({ userId, jobId, holdId, kind: entry.kind, credits: entry.credits, createdAt: now });
  // A hold is released once (a partial unique index); a second release, even from another runner, writes nothing.
  const [row] = await (entry.kind === "release" ? insert.onConflictDoNothing() : insert).returning({ id: creditEvent.id });
  if (row === undefined) {
    if (entry.kind === "release") return null;
    throw new Error("recordCreditEvent: insert returned no row");
  }
  return row.id;
}

/**
 * Runs `fn` in one transaction that holds a lock for this user's credits until it ends, so two jobs of one user cannot
 * both check the windows before either holds. The lock is `pg_advisory_xact_lock` on a hash of the user id.
 */
export async function withUserCreditLock<T>(db: Db, userId: string, fn: (tx: Db) => Promise<T>): Promise<T> {
  return db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`credits:${userId}`}, 0))`);
    return fn(tx);
  });
}

/** The user's entries from the last 7 days up to `now`, oldest first. Only this user's rows, whatever the caller passes. */
export async function listCreditEvents(db: Db, userId: string, now: Date = new Date()): Promise<CreditEvent[]> {
  const rows = await db
    .select({ id: creditEvent.id, kind: creditEvent.kind, credits: creditEvent.credits, jobId: creditEvent.jobId, holdId: creditEvent.holdId, createdAt: creditEvent.createdAt })
    .from(creditEvent)
    .where(and(eq(creditEvent.userId, userId), gt(creditEvent.createdAt, new Date(now.getTime() - LONGEST_WINDOW_MS)), lte(creditEvent.createdAt, now)))
    .orderBy(asc(creditEvent.createdAt), asc(creditEvent.id));
  return rows;
}

/** The read API: each window's used, limit, remaining and and the time its oldest entry expires (not a retry time; use `nextAvailableAt` from `@tutorio/core`). */
export async function getCreditWindows(db: Db, userId: string, now: Date = new Date()): Promise<CreditWindow[]> {
  return creditWindows(await listCreditEvents(db, userId, now), now);
}

/** True only when all three of the user's windows have room for `amount` credits. */
export async function canSpendCredits(db: Db, userId: string, amount: number, now: Date = new Date()): Promise<boolean> {
  return canSpend(await listCreditEvents(db, userId, now), now, amount);
}

export interface JobHold {
  holdId: number;
  credits: number;
  /** Credits charged against this hold so far, over every attempt. */
  charged: number;
  released: boolean;
}

/** The hold a job took (one per job, kept across its retries) and what has been charged and released against it. Null when it took none. */
export async function getJobHold(db: Db, userId: string, jobId: string): Promise<JobHold | null> {
  const [hold] = await db
    .select({ id: creditEvent.id, credits: creditEvent.credits })
    .from(creditEvent)
    .where(and(eq(creditEvent.userId, userId), eq(creditEvent.jobId, jobId), eq(creditEvent.kind, "hold")))
    // The latest hold: a job paused by an exhausted provider releases its hold and takes a new one when it resumes (A-009).
    .orderBy(desc(creditEvent.id))
    .limit(1);
  if (hold === undefined) return null;
  const settled = await db.select({ kind: creditEvent.kind, credits: creditEvent.credits }).from(creditEvent).where(eq(creditEvent.holdId, hold.id));
  let charged = 0;
  let released = false;
  for (const e of settled) {
    if (e.kind === "charge") charged += e.credits;
    else released = true;
  }
  return { holdId: hold.id, credits: hold.credits, charged, released };
}

/**
 * Holds nobody released whose job has ended (succeeded, failed or cancelled; a timed-out job is failed by the claim that
 * finds its lease expired). The runner settles these each tick, so a cancel or a crash cannot keep credits held.
 */
export async function listUnreleasedEndedHolds(db: Db, limit: number): Promise<{ userId: string; jobId: string }[]> {
  const releases = alias(creditEvent, "releases");
  const rows = await db
    .select({ userId: creditEvent.userId, jobId: creditEvent.jobId })
    .from(creditEvent)
    .innerJoin(job, eq(job.id, creditEvent.jobId))
    .where(
      and(
        eq(creditEvent.kind, "hold"),
        inArray(job.status, ["succeeded", "failed", "cancelled"]),
        notExists(db.select({ one: sql`1` }).from(releases).where(and(eq(releases.holdId, creditEvent.id), eq(releases.kind, "release")))),
      ),
    )
    .orderBy(asc(creditEvent.id))
    .limit(limit);
  return rows.flatMap((r) => (r.jobId === null ? [] : [{ userId: r.userId, jobId: r.jobId }]));
}
