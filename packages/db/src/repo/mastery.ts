import { and, asc, eq } from "drizzle-orm";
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
