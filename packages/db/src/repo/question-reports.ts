import { and, asc, desc, eq, gt, inArray, sql } from "drizzle-orm";
import type { QuestionFlag } from "@tutorio/core";
import type { Db } from "../client";
import { attempt, learningSession, question, questionFlag, questionReport, retiredQuestion, user } from "../schema";
import { pastQuestion } from "../schema/past-questions";
import { newId } from "./ids";
import { afterLastHumanDecision, canonicalQuestionId, lockPastQuestionModule, questionFamily, recomputeKeyStatusTx } from "./keys";

export type ReportReason = (typeof questionReport.$inferInsert)["reason"];
export type ReviewDecision = "reviewed" | "dismissed";

export interface ReportInput {
  questionId: string;
  /** The session the question was shown in; null for a question shown outside a session (past-paper practice). */
  sessionId: string | null;
  reason: ReportReason;
  note: string | null;
}

export type ReportOutcome = "created" | "duplicate" | "limit" | "not_found";

/**
 * Files a report for a question the student was shown. The student row is locked first so concurrent reports cannot
 * slip past the daily limit; a second report of the same question is a no-op. Here a session is checked only for
 * ownership; the caller checks that the student was shown the question. A `wrong_answer` report disputes the question
 * in the same transaction (D-15), whatever its source; other reasons change nothing about its key.
 */
export async function submitQuestionReport(
  db: Db,
  userId: string,
  input: ReportInput,
  limit: { perDay: number; since: Date },
  now: Date,
): Promise<ReportOutcome> {
  return db.transaction(async (tx) => {
    const [owner] = await tx.select({ id: user.id }).from(user).where(eq(user.id, userId)).for("no key update");
    if (owner === undefined) return "not_found";
    if (input.sessionId !== null) {
      const [session] = await tx
        .select({ id: learningSession.id })
        .from(learningSession)
        .where(and(eq(learningSession.id, input.sessionId), eq(learningSession.userId, userId)));
      if (session === undefined) return "not_found";
    }
    await lockPastQuestionModule(tx, input.questionId);
    const questionId = await canonicalQuestionId(tx, input.questionId);
    if (!(await lockQuestionForReview(tx, questionId))) return "not_found";
    const [existing] = await tx
      .select({ id: questionReport.id })
      .from(questionReport)
      .where(and(eq(questionReport.userId, userId), sql`${questionReport.questionId} in ${questionFamily(questionId)}`,
        eq(questionReport.status, "open")));
    if (existing !== undefined) return "duplicate";
    const [recent] = await tx
      .select({ n: sql<number>`count(*)::int` })
      .from(questionReport)
      .where(and(eq(questionReport.userId, userId), gt(questionReport.createdAt, limit.since)));
    if ((recent?.n ?? 0) >= limit.perDay) return "limit";
    const createdAt = input.reason === "wrong_answer" ? await afterLastHumanDecision(tx, questionId, now) : now;
    await tx.insert(questionReport).values({
      id: newId(),
      userId,
      questionId,
      sessionId: input.sessionId,
      reason: input.reason,
      note: input.note,
      createdAt,
    });
    if (input.reason === "wrong_answer") await recomputeKeyStatusTx(tx, questionId, createdAt);
    return "created";
  });
}

/** Everything a reviewer needs about one reported question. Never names the students. */
export interface ReportedQuestion {
  questionId: string;
  prompt: string;
  expectedAnswer: string | null;
  reports: number;
  reasons: Partial<Record<ReportReason, number>>;
  notes: string[];
  firstReportedAt: Date;
}

const MAX_NOTES = 5;

/** Questions with open reports, most-reported first. */
export async function listReportedQuestions(db: Db, limit = 50): Promise<ReportedQuestion[]> {
  const effectiveId = sql<string>`coalesce(${pastQuestion.aliasOf}, ${questionReport.questionId})`;
  const grouped = await db
    .select({
      questionId: effectiveId,
      reports: sql<number>`count(*)::int`,
      firstAt: sql<Date>`min(${questionReport.createdAt})`,
    })
    .from(questionReport)
    .leftJoin(pastQuestion, eq(pastQuestion.questionId, questionReport.questionId))
    .where(eq(questionReport.status, "open"))
    .groupBy(effectiveId)
    .orderBy(desc(sql`count(*)`), asc(sql`min(${questionReport.createdAt})`))
    .limit(limit);
  if (grouped.length === 0) return [];
  const ids = grouped.map((g) => g.questionId);
  const [questions, rows] = await Promise.all([
    db.select({ id: question.id, prompt: question.prompt, expectedAnswer: question.expectedAnswer }).from(question).where(inArray(question.id, ids)),
    db
      .select({ questionId: effectiveId, reason: questionReport.reason, note: questionReport.note, createdAt: questionReport.createdAt })
      .from(questionReport)
      .leftJoin(pastQuestion, eq(pastQuestion.questionId, questionReport.questionId))
      .where(and(eq(questionReport.status, "open"), inArray(effectiveId, ids)))
      .orderBy(desc(questionReport.createdAt)),
  ]);
  return grouped.map((g) => {
    const mine = rows.filter((r) => r.questionId === g.questionId);
    const reasons: ReportedQuestion["reasons"] = {};
    for (const r of mine) reasons[r.reason] = (reasons[r.reason] ?? 0) + 1;
    const q = questions.find((x) => x.id === g.questionId);
    return {
      questionId: g.questionId,
      prompt: q?.prompt ?? "",
      expectedAnswer: q?.expectedAnswer ?? null,
      reports: g.reports,
      reasons,
      notes: mine.flatMap((r) => (r.note === null || r.note.trim() === "" ? [] : [r.note])).slice(0, MAX_NOTES),
      firstReportedAt: new Date(g.firstAt),
    };
  });
}

/**
 * Records a reviewer's decision on every open report of a question. Returns how many were decided. Closing the
 * reports (reviewed or dismissed) recomputes the key in the same transaction, so a question disputed only by reports
 * returns to the status its evidence gives (null for authored and generated questions).
 */
export async function decideQuestionReports(db: Db, questionId: string, status: ReviewDecision, reviewer: string, now: Date): Promise<number> {
  return db.transaction(async (tx) => {
    await lockPastQuestionModule(tx, questionId);
    const target = await canonicalQuestionId(tx, questionId);
    if (!(await lockQuestionForReview(tx, target))) return 0;
    const rows = await tx
      .update(questionReport)
      .set({ status, reviewer, reviewedAt: now })
      .where(and(sql`${questionReport.questionId} in ${questionFamily(target)}`, eq(questionReport.status, "open")))
      .returning({ id: questionReport.id, reason: questionReport.reason });
    if (rows.some((r) => r.reason === "wrong_answer")) await recomputeKeyStatusTx(tx, target, now);
    return rows.length;
  });
}

/**
 * Stores the flags `flagQuestions` produced. A flag a reviewer already decided stays decided; an open one is
 * refreshed with the latest numbers. Returns how many rows are now open because of this call (new or refreshed).
 */
export async function upsertQuestionFlags(db: Db, flags: readonly QuestionFlag[], now: Date): Promise<number> {
  let open = 0;
  for (const f of flags) {
    const details = { ...f } as unknown as Record<string, unknown>;
    const rows = await db
      .insert(questionFlag)
      .values({ questionId: f.questionId, reason: f.reason, details, flaggedAt: now, updatedAt: now })
      .onConflictDoUpdate({
        target: [questionFlag.questionId, questionFlag.reason],
        set: { details, updatedAt: now },
        setWhere: eq(questionFlag.status, "open"),
      })
      .returning({ questionId: questionFlag.questionId });
    open += rows.length;
  }
  return open;
}

export interface FlaggedQuestion {
  questionId: string;
  reason: string;
  prompt: string;
  expectedAnswer: string | null;
  detail: string;
  flaggedAt: Date;
}

export async function listFlaggedQuestions(db: Db, limit = 50): Promise<FlaggedQuestion[]> {
  const rows = await db
    .select({
      questionId: questionFlag.questionId,
      reason: questionFlag.reason,
      details: questionFlag.details,
      flaggedAt: questionFlag.flaggedAt,
      prompt: question.prompt,
      expectedAnswer: question.expectedAnswer,
    })
    .from(questionFlag)
    .innerJoin(question, eq(question.id, questionFlag.questionId))
    .where(eq(questionFlag.status, "open"))
    .orderBy(asc(questionFlag.flaggedAt), asc(questionFlag.questionId))
    .limit(limit);
  return rows.map((r) => ({
    questionId: r.questionId,
    reason: r.reason,
    prompt: r.prompt,
    expectedAnswer: r.expectedAnswer,
    detail: typeof r.details["detail"] === "string" ? r.details["detail"] : "",
    flaggedAt: r.flaggedAt,
  }));
}

export async function decideQuestionFlag(db: Db, questionId: string, reason: string, status: ReviewDecision, reviewer: string, now: Date): Promise<boolean> {
  const rows = await db
    .update(questionFlag)
    .set({ status, reviewer, updatedAt: now })
    .where(and(eq(questionFlag.questionId, questionId), eq(questionFlag.reason, reason), eq(questionFlag.status, "open")))
    .returning({ questionId: questionFlag.questionId });
  return rows.length > 0;
}

/** One attempt as the flagging rules need it. `dontKnow` is computed in SQL so response text is never loaded. */
export interface FlagAttemptRow {
  userId: string;
  questionId: string;
  conceptId: string;
  outcome: (typeof attempt.$inferSelect)["outcome"];
  maxHintLevel: number;
  dontKnow: boolean;
}

/** Attempts since `since`, for the flagging job. Reads every student's attempts; the result never leaves the server. */
export async function listAttemptsForFlagging(db: Db, since: Date, dontKnowResponse: string): Promise<FlagAttemptRow[]> {
  return db
    .select({
      userId: attempt.userId,
      questionId: attempt.questionId,
      conceptId: attempt.conceptId,
      outcome: attempt.outcome,
      maxHintLevel: attempt.maxHintLevel,
      dontKnow: sql<boolean>`${attempt.response} = ${dontKnowResponse}`,
    })
    .from(attempt)
    .where(gt(attempt.createdAt, since));
}

export type RetireOutcome = "retired" | "already" | "not_found";

/**
 * Takes a question out of service for good and closes its open reports and flags as reviewed, in one transaction.
 * Selection reads `listRetiredQuestionIds`. Attempts and mastery are not touched.
 */
export function retireQuestion(db: Db, questionId: string, reviewer: string, now: Date): Promise<RetireOutcome> {
  return db.transaction(async (tx) => {
    await lockPastQuestionModule(tx, questionId);
    if (!(await lockQuestionForReview(tx, questionId))) return "not_found";
    return retireQuestionTx(tx, questionId, reviewer, now);
  });
}

/** Mutates the existing retirement path with the question row already locked by the caller. */
export async function retireQuestionTx(tx: Db, questionId: string, reviewer: string, now: Date): Promise<RetireOutcome> {
  const inserted = await tx
    .insert(retiredQuestion)
    .values({ questionId, retiredBy: reviewer, retiredAt: now })
    .onConflictDoNothing()
    .returning({ id: retiredQuestion.questionId });
  const closed = await tx
    .update(questionReport)
    .set({ status: "reviewed", reviewer, reviewedAt: now })
    .where(and(sql`${questionReport.questionId} in ${questionFamily(questionId)}`, eq(questionReport.status, "open")))
    .returning({ reason: questionReport.reason });
  if (closed.some((r) => r.reason === "wrong_answer")) await recomputeKeyStatusTx(tx, questionId, now);
  await tx
    .update(questionFlag)
    .set({ status: "reviewed", reviewer, updatedAt: now })
    .where(and(eq(questionFlag.questionId, questionId), eq(questionFlag.status, "open")));
  return inserted.length > 0 ? "retired" : "already";
}

/** Serializes reports with changes to their key and retirement. */
export async function lockQuestionForReview(tx: Db, questionId: string): Promise<boolean> {
  const [row] = await tx.select({ id: question.id }).from(question).where(eq(question.id, questionId)).for("no key update");
  return row !== undefined;
}

/** Ids of questions an admin has retired; merged with retired template ids when selecting. */
export async function listRetiredQuestionIds(db: Db): Promise<string[]> {
  const rows = await db.select({ id: retiredQuestion.questionId }).from(retiredQuestion);
  return rows.map((r) => r.id);
}
