import { and, asc, eq } from "drizzle-orm";
import type { Db } from "../client";
import { entailmentReview, factCard } from "../schema";
import { newId } from "./ids";

export interface FactCardInput {
  syllabusCode: string;
  subject: string;
  text: string;
  version?: string;
}

/** Stores one versioned syllabus fact; versions accumulate so citations stay stable. */
export async function insertFactCard(db: Db, input: FactCardInput): Promise<typeof factCard.$inferSelect> {
  const [row] = await db
    .insert(factCard)
    .values({ id: newId(), syllabusCode: input.syllabusCode, subject: input.subject, text: input.text, version: input.version ?? "1" })
    .returning();
  if (row === undefined) throw new Error("fact card insert returned no row");
  return row;
}

/** All versions of one syllabus point, oldest first. */
export async function listFactCardsBySyllabus(db: Db, syllabusCode: string): Promise<(typeof factCard.$inferSelect)[]> {
  return db.select().from(factCard).where(eq(factCard.syllabusCode, syllabusCode)).orderBy(asc(factCard.createdAt), asc(factCard.id));
}

export type EntailmentDecision = "accepted" | "rejected";

/**
 * Queues the entailment question "does this key follow from this card?". One row per pair:
 * re-queueing returns the existing row, so disagreements collect in one place.
 */
export async function queueEntailmentReview(db: Db, factCardId: string, questionId: string): Promise<typeof entailmentReview.$inferSelect> {
  await db.insert(entailmentReview).values({ id: newId(), factCardId, questionId }).onConflictDoNothing();
  const [row] = await db
    .select()
    .from(entailmentReview)
    .where(and(eq(entailmentReview.factCardId, factCardId), eq(entailmentReview.questionId, questionId)));
  if (row === undefined) throw new Error("review queue returned no row");
  return row;
}

/** Oldest pending reviews first — the teacher's work queue. */
export async function listPendingReviews(db: Db): Promise<(typeof entailmentReview.$inferSelect)[]> {
  return db
    .select()
    .from(entailmentReview)
    .where(eq(entailmentReview.status, "pending"))
    .orderBy(asc(entailmentReview.createdAt), asc(entailmentReview.id));
}

/**
 * Records a teacher's verdict. Only a pending review can be decided; decided rows are immutable,
 * so history cannot be rewritten. Returns false when the review is unknown or already decided.
 */
export async function decideReview(
  db: Db,
  reviewId: string,
  decision: { status: EntailmentDecision; reviewer: string; note?: string },
): Promise<boolean> {
  const rows = await db
    .update(entailmentReview)
    .set({ status: decision.status, reviewer: decision.reviewer, note: decision.note ?? null, updatedAt: new Date() })
    .where(and(eq(entailmentReview.id, reviewId), eq(entailmentReview.status, "pending")))
    .returning({ id: entailmentReview.id });
  return rows.length > 0;
}
