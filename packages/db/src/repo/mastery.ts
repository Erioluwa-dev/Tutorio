import { and, asc, eq, gte, inArray, lte } from "drizzle-orm";
import type { MasteryResult } from "@tutorio/core";
import type { Db } from "../client";
import { masteryEvent, masteryRecord } from "../schema";
import { newId } from "./ids";

export async function getMasteryRecord(db: Db, userId: string, conceptId: string): Promise<typeof masteryRecord.$inferSelect | null> {
  const [row] = await db
    .select()
    .from(masteryRecord)
    .where(and(eq(masteryRecord.userId, userId), eq(masteryRecord.conceptId, conceptId)));
  return row ?? null;
}

export async function listMasteryEvents(db: Db, userId: string, conceptId: string): Promise<(typeof masteryEvent.$inferSelect)[]> {
  return db
    .select()
    .from(masteryEvent)
    .where(and(eq(masteryEvent.userId, userId), eq(masteryEvent.conceptId, conceptId)))
    .orderBy(asc(masteryEvent.createdAt), asc(masteryEvent.id));
}

/** State changes since `since`, oldest first, for the end-of-session recap. */
export async function listMasteryEventsSince(db: Db, userId: string, since: Date): Promise<(typeof masteryEvent.$inferSelect)[]> {
  return db
    .select()
    .from(masteryEvent)
    .where(and(eq(masteryEvent.userId, userId), gte(masteryEvent.createdAt, since)))
    .orderBy(asc(masteryEvent.createdAt), asc(masteryEvent.id));
}

/**
 * Applies a core MasteryResult atomically: record, audit event and regression marker commit together.
 * Returns false (and writes nothing) when the result carries no event.
 */
export async function applyMasteryResult(
  db: Db,
  userId: string,
  conceptId: string,
  result: MasteryResult,
  now: Date,
  evidenceCount?: number,
): Promise<boolean> {
  const ev = result.event;
  if (ev === null) return false;
  await db.transaction(async (tx) => {
    // REGRESSED stamps the marker; any other target state (recovery) clears it.
    const regressedAt = result.state === "REGRESSED" ? now : null;
    const values = {
      state: result.state,
      lastEvaluatedAt: now,
      regressedAt,
      ...(evidenceCount !== undefined && { evidenceCount }),
    };
    await tx
      .insert(masteryRecord)
      .values({ id: newId(), userId, conceptId, evidenceCount: evidenceCount ?? ev.evidence_attempt_ids.length, ...values })
      .onConflictDoUpdate({ target: [masteryRecord.userId, masteryRecord.conceptId], set: values });
    await tx.insert(masteryEvent).values({
      id: newId(),
      userId,
      conceptId,
      fromState: ev.from_state,
      toState: ev.to_state,
      rule: ev.rule,
      evidenceAttemptIds: ev.evidence_attempt_ids,
      createdAt: now,
    });
  });
  return true;
}

/** Stores when a concept is next due for review; a no-op for a concept with no mastery record yet. */
export async function setNextReview(db: Db, userId: string, conceptId: string, at: Date | null): Promise<void> {
  await db
    .update(masteryRecord)
    .set({ nextReviewAt: at })
    .where(and(eq(masteryRecord.userId, userId), eq(masteryRecord.conceptId, conceptId)));
}

/** Concepts the student has reached PROFICIENT or MASTERED whose scheduled review is due. */
export async function listDueReviewConceptIds(db: Db, userId: string, now: Date): Promise<string[]> {
  const rows = await db
    .select({ conceptId: masteryRecord.conceptId })
    .from(masteryRecord)
    .where(
      and(
        eq(masteryRecord.userId, userId),
        inArray(masteryRecord.state, ["PROFICIENT", "MASTERED"]),
        lte(masteryRecord.nextReviewAt, now),
      ),
    )
    .orderBy(asc(masteryRecord.nextReviewAt));
  return rows.map((r) => r.conceptId);
}
