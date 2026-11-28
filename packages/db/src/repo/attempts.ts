import { and, asc, eq, isNull } from "drizzle-orm";
import { keyCountsForMastery, type AttemptOutcome, type MasteryAttempt, type WorkingRecord } from "@tutorio/core";
import type { Db } from "../client";
import { attempt, hintEvent, learningSession, question } from "../schema";
import { pastQuestion } from "../schema/past-questions";
import { EXTRACTED_SOURCES } from "./curriculum";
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
  await db.select({ id: question.id }).from(question).where(eq(question.id, input.questionId)).for("no key update");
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

/**
 * Oldest first, shaped for core computeMastery (the evidence contract, E-006): the re-graded outcome replaces the
 * original when set; a mock attempt counts as a transfer item; `key_counts` is false when the question's current key
 * does not count for mastery or the attempt was voided. Legacy questions (no key status) are exactly as before.
 *
 * `verification_tier` describes how a generated question's key was checked (D-8); extracted past and assignment
 * items are governed by their key status instead (D-15), so their tier (always `unverified`) is not passed on.
 */
export async function listMasteryAttempts(db: Db, userId: string, conceptId: string): Promise<MasteryAttempt[]> {
  const rows = await db
    .select({
      id: attempt.id,
      outcome: attempt.outcome,
      regradedOutcome: attempt.regradedOutcome,
      voidedAt: attempt.voidedAt,
      maxHintLevel: attempt.maxHintLevel,
      mode: attempt.mode,
      variantGroup: question.variantGroup,
      isTransfer: question.isTransfer,
      verificationTier: question.verificationTier,
      source: question.source,
      keyStatus: question.keyStatus,
      keyClass: pastQuestion.keyClass,
      createdAt: attempt.createdAt,
      confidence: attempt.selfReportedConfidence,
      difficulty: question.difficulty,
    })
    .from(attempt)
    .innerJoin(question, eq(question.id, attempt.questionId))
    .leftJoin(pastQuestion, eq(pastQuestion.questionId, attempt.questionId))
    .where(and(eq(attempt.userId, userId), eq(attempt.conceptId, conceptId)))
    // id breaks ties so ordering is deterministic for equal timestamps.
    .orderBy(asc(attempt.createdAt), asc(attempt.id));
  return rows.map((r) => {
    const keyCounts = r.voidedAt === null && keyCountsForMastery(r.keyStatus, r.keyClass);
    const extracted = (EXTRACTED_SOURCES as readonly string[]).includes(r.source);
    return {
      id: r.id,
      outcome: r.regradedOutcome ?? r.outcome,
      max_hint_level: r.maxHintLevel,
      mode: r.mode,
      variant_group: r.variantGroup,
      is_transfer: r.isTransfer || r.mode === "mock",
      ...(!extracted && { verification_tier: r.verificationTier }),
      created_at: r.createdAt.toISOString(),
      self_reported_confidence: r.confidence,
      difficulty: r.difficulty,
      ...(!keyCounts && { key_counts: false }),
    };
  });
}

export type StandaloneAttemptMode = Exclude<(typeof attempt.$inferSelect)["mode"], "session">;

export interface StandaloneAttemptInput extends Omit<AttemptInput, "sessionId"> {
  mode: StandaloneAttemptMode;
}

/** An attempt made outside a session (D-18): past-paper practice, a mock, an assignment. The caller checks visibility. */
export async function recordStandaloneAttempt(db: Db, userId: string, input: StandaloneAttemptInput): Promise<typeof attempt.$inferSelect> {
  await db.select({ id: question.id }).from(question).where(eq(question.id, input.questionId)).for("no key update");
  const [row] = await db
    .insert(attempt)
    .values({
      id: newId(),
      sessionId: null,
      mode: input.mode,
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

/** The concepts a question is about, or null when it does not exist. */
export async function getQuestionConceptIds(db: Db, questionId: string): Promise<string[] | null> {
  const [row] = await db.select({ conceptIds: question.conceptIds }).from(question).where(eq(question.id, questionId));
  return row?.conceptIds ?? null;
}
