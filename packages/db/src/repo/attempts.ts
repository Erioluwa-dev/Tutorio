import { and, asc, eq, isNull } from "drizzle-orm";
import type { AttemptOutcome, MasteryAttempt, WorkingRecord } from "@tutorio/core";
import type { Db } from "../client";
import { attempt, hintEvent, learningSession, question } from "../schema";
import { newId } from "./ids";

export interface AttemptInput {
  sessionId: string;
  questionId: string;
  conceptId: string;
  response: string;
  outcome: AttemptOutcome;
  gradedBy: "deterministic" | "llm";
  maxHintLevel?: number;
  selfReportedConfidence?: "low" | "medium" | "high";
  reasoningQuality?: string;
  /** The student's shown working and its step verdicts (T-010). */
  working?: WorkingRecord;
  createdAt?: Date;
}

/** Returns null if the session is not the user's. */
export async function recordAttempt(db: Db, userId: string, input: AttemptInput): Promise<typeof attempt.$inferSelect | null> {
  const [owned] = await db
    .select({ id: learningSession.id })
    .from(learningSession)
    .where(and(eq(learningSession.id, input.sessionId), eq(learningSession.userId, userId)));
  if (owned === undefined) return null;
  const [row] = await db
    .insert(attempt)
    .values({
      id: newId(),
      sessionId: input.sessionId,
      questionId: input.questionId,
      userId,
      conceptId: input.conceptId,
      response: input.response,
      outcome: input.outcome,
      gradedBy: input.gradedBy,
      maxHintLevel: input.maxHintLevel ?? 0,
      selfReportedConfidence: input.selfReportedConfidence ?? null,
      reasoningQuality: input.reasoningQuality ?? null,
      working: input.working ?? null,
      ...(input.createdAt !== undefined && { createdAt: input.createdAt }),
    })
    .returning();
  if (row === undefined) throw new Error("attempt insert returned no row");
  return row;
}

/** Oldest first, shaped for core computeMastery. */
export async function listMasteryAttempts(db: Db, userId: string, conceptId: string): Promise<MasteryAttempt[]> {
  const rows = await db
    .select({
      id: attempt.id,
      outcome: attempt.outcome,
      maxHintLevel: attempt.maxHintLevel,
      variantGroup: question.variantGroup,
      isTransfer: question.isTransfer,
      verificationTier: question.verificationTier,
      createdAt: attempt.createdAt,
      confidence: attempt.selfReportedConfidence,
      difficulty: question.difficulty,
    })
    .from(attempt)
    .innerJoin(question, eq(question.id, attempt.questionId))
    .where(and(eq(attempt.userId, userId), eq(attempt.conceptId, conceptId)))
    // id breaks ties so ordering is deterministic for equal timestamps.
    .orderBy(asc(attempt.createdAt), asc(attempt.id));
  return rows.map((r) => ({
    id: r.id,
    outcome: r.outcome,
    max_hint_level: r.maxHintLevel,
    variant_group: r.variantGroup,
    is_transfer: r.isTransfer,
    verification_tier: r.verificationTier,
    created_at: r.createdAt.toISOString(),
    self_reported_confidence: r.confidence,
    difficulty: r.difficulty,
  }));
}

export async function recordHintEvent(
  db: Db,
  userId: string,
  input: { sessionId: string; questionId: string; level: number; content: string; attemptId?: string },
): Promise<typeof hintEvent.$inferSelect | null> {
  const [owned] = await db
    .select({ id: learningSession.id })
    .from(learningSession)
    .where(and(eq(learningSession.id, input.sessionId), eq(learningSession.userId, userId)));
  if (owned === undefined) return null;
  const [row] = await db
    .insert(hintEvent)
    .values({
      id: newId(),
      userId,
      sessionId: input.sessionId,
      questionId: input.questionId,
      level: input.level,
      content: input.content,
      attemptId: input.attemptId ?? null,
    })
    .returning();
  if (row === undefined) throw new Error("hint insert returned no row");
  return row;
}

/** Links hints requested before an answer to the attempt they preceded; returns how many rows changed. */
export async function attachHintsToAttempt(
  db: Db,
  userId: string,
  input: { sessionId: string; questionId: string; attemptId: string },
): Promise<number> {
  const rows = await db
    .update(hintEvent)
    .set({ attemptId: input.attemptId })
    .where(
      and(
        eq(hintEvent.userId, userId),
        eq(hintEvent.sessionId, input.sessionId),
        eq(hintEvent.questionId, input.questionId),
        isNull(hintEvent.attemptId),
      ),
    )
    .returning({ id: hintEvent.id });
  return rows.length;
}
