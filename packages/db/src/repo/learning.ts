import { and, desc, eq, inArray, isNull, sql } from "drizzle-orm";
import type { MasteryState } from "@tutorio/core";
import type { Db } from "../client";
import {
  agentRun,
  attempt,
  concept,
  course,
  curriculum,
  errorDiagnosis,
  learningSession,
  masteryRecord,
  misconceptionType,
  question,
  studentMisconception,
} from "../schema";
import { newId } from "./ids";
import { getSession, type StoredSession } from "./sessions";

export interface CourseWithCurriculum {
  course: typeof course.$inferSelect;
  curriculumSlug: string;
  curriculumTitle: string;
}

export async function getCourse(db: Db, userId: string, courseId: string): Promise<CourseWithCurriculum | null> {
  const [row] = await db
    .select({ course, slug: curriculum.slug, title: curriculum.title })
    .from(course)
    .innerJoin(curriculum, eq(curriculum.id, course.curriculumId))
    .where(and(eq(course.id, courseId), eq(course.userId, userId)));
  return row === undefined ? null : { course: row.course, curriculumSlug: row.slug, curriculumTitle: row.title };
}

/** Newest first. */
export async function listCourses(db: Db, userId: string): Promise<CourseWithCurriculum[]> {
  const rows = await db
    .select({ course, slug: curriculum.slug, title: curriculum.title })
    .from(course)
    .innerJoin(curriculum, eq(curriculum.id, course.curriculumId))
    // The private overlay course (D-42) is reached through its topics, never listed beside the student's courses.
    .where(and(eq(course.userId, userId), isNull(curriculum.ownerUserId)))
    .orderBy(desc(course.createdAt), desc(course.id));
  return rows.map((r) => ({ course: r.course, curriculumSlug: r.slug, curriculumTitle: r.title }));
}

/** Newest first. */
export async function listSessions(db: Db, userId: string): Promise<StoredSession[]> {
  const rows = await db
    .select({ id: learningSession.id })
    .from(learningSession)
    .where(eq(learningSession.userId, userId))
    .orderBy(desc(learningSession.startedAt), desc(learningSession.id));
  const sessions: StoredSession[] = [];
  for (const r of rows) {
    const s = await getSession(db, userId, r.id);
    if (s !== null) sessions.push(s);
  }
  return sessions;
}

export interface AttemptDetail {
  id: string;
  /** Null for attempts made outside a session (past papers, mocks, assignments; D-18). */
  sessionId: string | null;
  mode: typeof attempt.$inferSelect.mode;
  questionId: string;
  conceptId: string;
  outcome: typeof attempt.$inferSelect.outcome;
  maxHintLevel: number;
  variantGroup: string;
  isTransfer: boolean;
  createdAt: Date;
  verificationTier: typeof question.$inferSelect.verificationTier;
  selfReportedConfidence: typeof attempt.$inferSelect.selfReportedConfidence;
  gradedBy: typeof attempt.$inferSelect.gradedBy;
  difficulty: number;
  /** The student's working with a verdict per line (T-010); null when none was shown. */
  working: typeof attempt.$inferSelect.working;
}

const attemptDetailColumns = {
  id: attempt.id,
  sessionId: attempt.sessionId,
  mode: attempt.mode,
  questionId: attempt.questionId,
  conceptId: attempt.conceptId,
  outcome: attempt.outcome,
  maxHintLevel: attempt.maxHintLevel,
  variantGroup: question.variantGroup,
  isTransfer: question.isTransfer,
  createdAt: attempt.createdAt,
  verificationTier: question.verificationTier,
  selfReportedConfidence: attempt.selfReportedConfidence,
  gradedBy: attempt.gradedBy,
  difficulty: question.difficulty,
  working: attempt.working,
};

/** Newest first. */
export async function listUserAttempts(db: Db, userId: string, opts: { limit?: number } = {}): Promise<AttemptDetail[]> {
  const q = db
    .select(attemptDetailColumns)
    .from(attempt)
    .innerJoin(question, eq(question.id, attempt.questionId))
    .where(eq(attempt.userId, userId))
    .orderBy(desc(attempt.createdAt), desc(attempt.id));
  return opts.limit === undefined ? q : q.limit(opts.limit);
}

export async function getAttemptsByIds(db: Db, userId: string, ids: readonly string[]): Promise<AttemptDetail[]> {
  if (ids.length === 0) return [];
  return db
    .select(attemptDetailColumns)
    .from(attempt)
    .innerJoin(question, eq(question.id, attempt.questionId))
    .where(and(eq(attempt.userId, userId), inArray(attempt.id, [...ids])));
}

export async function recordErrorDiagnosis(
  db: Db,
  userId: string,
  input: {
    attemptId: string;
    errorType: typeof errorDiagnosis.$inferInsert.errorType;
    misconceptionTypeId: string | null;
    explanation: string;
    confidence: number;
  },
): Promise<typeof errorDiagnosis.$inferSelect | null> {
  const [owned] = await db.select({ id: attempt.id }).from(attempt).where(and(eq(attempt.id, input.attemptId), eq(attempt.userId, userId)));
  if (owned === undefined) return null;
  const [row] = await db
    .insert(errorDiagnosis)
    .values({
      id: newId(),
      userId,
      attemptId: input.attemptId,
      errorType: input.errorType,
      misconceptionTypeId: input.misconceptionTypeId,
      explanation: input.explanation,
      confidence: input.confidence,
    })
    .returning();
  if (row === undefined) throw new Error("error_diagnosis insert returned no row");
  return row;
}

/** Creates the row as active, or re-activates a resolved one; either way evidence_count increases by one. */
export async function upsertStudentMisconception(
  db: Db,
  userId: string,
  misconceptionTypeId: string,
  now: Date,
): Promise<typeof studentMisconception.$inferSelect> {
  const [row] = await db
    .insert(studentMisconception)
    .values({ id: newId(), userId, misconceptionTypeId, status: "active", evidenceCount: 1, firstSeenAt: now })
    .onConflictDoUpdate({
      target: [studentMisconception.userId, studentMisconception.misconceptionTypeId],
      set: { status: "active", resolvedAt: null, evidenceCount: sql`${studentMisconception.evidenceCount} + 1` },
    })
    .returning();
  if (row === undefined) throw new Error("student_misconception upsert returned no row");
  return row;
}

/**
 * The tutor chat noticed this mistake in what the learner wrote (R-011). A first sighting opens it as active with no
 * graded evidence, so teaching addresses it; later sightings only add to the chat count. A mistake the learner has
 * since resolved stays resolved: a chat remark is too weak to reopen what graded answers closed.
 */
export async function recordChatMisconceptionSignal(db: Db, userId: string, misconceptionTypeId: string, now: Date): Promise<typeof studentMisconception.$inferSelect> {
  const [row] = await db
    .insert(studentMisconception)
    .values({ id: newId(), userId, misconceptionTypeId, status: "active", evidenceCount: 0, chatSignalCount: 1, firstSeenAt: now })
    .onConflictDoUpdate({
      target: [studentMisconception.userId, studentMisconception.misconceptionTypeId],
      set: { chatSignalCount: sql`${studentMisconception.chatSignalCount} + 1` },
    })
    .returning();
  if (row === undefined) throw new Error("student_misconception chat signal returned no row");
  return row;
}

/** Marks the user's active misconceptions of one concept resolved; returns how many changed. */
export async function resolveConceptMisconceptions(db: Db, userId: string, conceptId: string, now: Date): Promise<number> {
  const ids = (await db.select({ id: misconceptionType.id }).from(misconceptionType).where(eq(misconceptionType.conceptId, conceptId))).map((r) => r.id);
  if (ids.length === 0) return 0;
  const rows = await db
    .update(studentMisconception)
    .set({ status: "resolved", resolvedAt: now })
    .where(
      and(
        eq(studentMisconception.userId, userId),
        eq(studentMisconception.status, "active"),
        inArray(studentMisconception.misconceptionTypeId, ids),
      ),
    )
    .returning({ id: studentMisconception.id });
  return rows.length;
}

export interface StudentMisconceptionDetail {
  misconceptionTypeId: string;
  conceptId: string;
  description: string;
  status: "active" | "resolved";
  evidenceCount: number;
  /** Times the tutor chat noticed it; soft evidence that is never graded. */
  chatSignalCount: number;
  firstSeenAt: Date;
  resolvedAt: Date | null;
}

export async function listStudentMisconceptions(db: Db, userId: string): Promise<StudentMisconceptionDetail[]> {
  return db
    .select({
      misconceptionTypeId: studentMisconception.misconceptionTypeId,
      conceptId: misconceptionType.conceptId,
      description: misconceptionType.description,
      status: studentMisconception.status,
      evidenceCount: studentMisconception.evidenceCount,
      chatSignalCount: studentMisconception.chatSignalCount,
      firstSeenAt: studentMisconception.firstSeenAt,
      resolvedAt: studentMisconception.resolvedAt,
    })
    .from(studentMisconception)
    .innerJoin(misconceptionType, eq(misconceptionType.id, studentMisconception.misconceptionTypeId))
    .where(eq(studentMisconception.userId, userId))
    .orderBy(desc(studentMisconception.firstSeenAt), studentMisconception.misconceptionTypeId);
}

export async function listMasteryRecords(
  db: Db,
  userId: string,
): Promise<{ conceptId: string; state: MasteryState; evidenceCount: number; lastEvaluatedAt: Date | null; nextReviewAt: Date | null }[]> {
  const rows = await db
    .select({
      conceptId: masteryRecord.conceptId,
      state: masteryRecord.state,
      evidenceCount: masteryRecord.evidenceCount,
      lastEvaluatedAt: masteryRecord.lastEvaluatedAt,
      nextReviewAt: masteryRecord.nextReviewAt,
    })
    .from(masteryRecord)
    .innerJoin(concept, eq(concept.id, masteryRecord.conceptId))
    .where(eq(masteryRecord.userId, userId));
  return rows;
}

/** Gateway calls (not provider attempts): runs of one call share a trace id. */
export async function countSessionAgentCalls(db: Db, userId: string, sessionId: string): Promise<number> {
  const [row] = await db
    .select({ n: sql<string | number>`count(distinct ${agentRun.traceId})` })
    .from(agentRun)
    .where(and(eq(agentRun.userId, userId), eq(agentRun.sessionId, sessionId)));
  return Number(row?.n ?? 0);
}
