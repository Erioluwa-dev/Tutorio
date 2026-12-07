import { and, asc, eq, gt, lte } from "drizzle-orm";
import { CREDIT_WINDOWS, canSpend, creditWindows, type CreditEvent, type CreditEventKind, type CreditWindow } from "@tutorio/core";
import type { Db } from "../client";
import { creditEvent } from "../schema/credit-events";
import { job } from "../schema/jobs";

/** The longest window; nothing older than this can change any window's numbers. */
const LONGEST_WINDOW_MS = Math.max(...CREDIT_WINDOWS.map((w) => w.ms));

export interface NewCreditEvent {
  kind: CreditEventKind;
  credits: number;
  jobId?: string | null;
}

/**
 * Appends one ledger entry for the user. Returns false (and writes nothing) when `jobId` is not this user's job.
 * Credits must be a whole number of 0 or more; the table checks it too.
 */
export async function recordCreditEvent(db: Db, userId: string, entry: NewCreditEvent, now: Date = new Date()): Promise<boolean> {
  if (!Number.isInteger(entry.credits) || entry.credits < 0) throw new Error(`recordCreditEvent: credits must be a whole number of 0 or more, got ${String(entry.credits)}`);
  const jobId = entry.jobId ?? null;
  if (jobId !== null) {
    const [owned] = await db.select({ id: job.id }).from(job).where(and(eq(job.id, jobId), eq(job.userId, userId)));
    if (owned === undefined) return false;
  }
  await db.insert(creditEvent).values({ userId, jobId, kind: entry.kind, credits: entry.credits, createdAt: now });
  return true;
}

/** The user's entries from the last 7 days up to `now`, oldest first. Only this user's rows, whatever the caller passes. */
export async function listCreditEvents(db: Db, userId: string, now: Date = new Date()): Promise<CreditEvent[]> {
  const rows = await db
    .select({ kind: creditEvent.kind, credits: creditEvent.credits, jobId: creditEvent.jobId, createdAt: creditEvent.createdAt })
    .from(creditEvent)
    .where(and(eq(creditEvent.userId, userId), gt(creditEvent.createdAt, new Date(now.getTime() - LONGEST_WINDOW_MS)), lte(creditEvent.createdAt, now)))
    .orderBy(asc(creditEvent.createdAt), asc(creditEvent.id));
  return rows;
}

/** The read API: each window's used, limit, remaining and when the next credits free up. */
export async function getCreditWindows(db: Db, userId: string, now: Date = new Date()): Promise<CreditWindow[]> {
  return creditWindows(await listCreditEvents(db, userId, now), now);
}

/** True only when all three of the user's windows have room for `amount` credits. */
export async function canSpendCredits(db: Db, userId: string, amount: number, now: Date = new Date()): Promise<boolean> {
  return canSpend(await listCreditEvents(db, userId, now), now, amount);
}
