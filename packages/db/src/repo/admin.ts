import { asc, eq, gt, isNull, sql } from "drizzle-orm";
import type { Db } from "../client";
import { agentRun, course, curriculum, entailmentReview, factCard, learningSession, question, questionFlag, questionReport, user, contentReport } from "../schema";

/** Totals for the internal admin screen. Counts only: no user content, no names or emails. */
export interface AdminOverview {
  users: number;
  courses: number;
  sessions: number;
  activeSessions: number;
  pendingReviews: number;
  /** Questions with open student reports, and open automatic flags (Q-003). */
  reportedQuestions: number;
  flaggedQuestions: number;
  /** Open reports about teaching, feedback, tutor replies and study notes (E-014). */
  contentReports: number;
  /** Provider attempts in the window, by status, with summed token and cost estimates. */
  agentRuns: { calls: number; failed: number; tokens: number; cost: number };
}

const n = sql<number>`count(*)::int`;

export async function adminOverview(db: Db, since: Date): Promise<AdminOverview> {
  const [[users], [courses], [sessions], [active], [pending], [reported], [flagged], [contentReports], [runs]] = await Promise.all([
    db.select({ n }).from(user),
    db.select({ n }).from(course).innerJoin(curriculum, eq(curriculum.id, course.curriculumId)).where(isNull(curriculum.ownerUserId)),
    db.select({ n }).from(learningSession),
    db.select({ n }).from(learningSession).where(sql`${learningSession.state} not in ('COMPLETED', 'PAUSED')`),
    db.select({ n }).from(entailmentReview).where(eq(entailmentReview.status, "pending")),
    db.select({ n: sql<number>`count(distinct ${questionReport.questionId})::int` }).from(questionReport).where(eq(questionReport.status, "open")),
    db.select({ n }).from(questionFlag).where(eq(questionFlag.status, "open")),
    db.select({ n }).from(contentReport).where(eq(contentReport.status, "open")),
    db
      .select({
        calls: n,
        failed: sql<number>`count(*) filter (where ${agentRun.status} <> 'succeeded')::int`,
        tokens: sql<number>`coalesce(sum(coalesce(${agentRun.tokensIn}, 0) + coalesce(${agentRun.tokensOut}, 0)), 0)::int`,
        cost: sql<number>`coalesce(sum(${agentRun.costEstimate}), 0)::float8`,
      })
      .from(agentRun)
      .where(gt(agentRun.createdAt, since)),
  ]);
  return {
    users: users?.n ?? 0,
    courses: courses?.n ?? 0,
    sessions: sessions?.n ?? 0,
    activeSessions: active?.n ?? 0,
    pendingReviews: pending?.n ?? 0,
    reportedQuestions: reported?.n ?? 0,
    flaggedQuestions: flagged?.n ?? 0,
    contentReports: contentReports?.n ?? 0,
    agentRuns: { calls: runs?.calls ?? 0, failed: runs?.failed ?? 0, tokens: runs?.tokens ?? 0, cost: runs?.cost ?? 0 },
  };
}

/** A pending entailment review with what the reviewer needs to judge it: the fact and the question's key. */
export interface ReviewItem {
  id: string;
  createdAt: Date;
  factCard: { id: string; syllabusCode: string; subject: string; text: string };
  question: { id: string; prompt: string; expectedAnswer: string | null };
}

/** Oldest first, like `listPendingReviews`, joined to the fact card and question. */
export async function listPendingReviewItems(db: Db, limit = 50): Promise<ReviewItem[]> {
  const rows = await db
    .select({
      id: entailmentReview.id,
      createdAt: entailmentReview.createdAt,
      factCardId: factCard.id,
      syllabusCode: factCard.syllabusCode,
      subject: factCard.subject,
      factText: factCard.text,
      questionId: question.id,
      prompt: question.prompt,
      expectedAnswer: question.expectedAnswer,
    })
    .from(entailmentReview)
    .innerJoin(factCard, eq(factCard.id, entailmentReview.factCardId))
    .innerJoin(question, eq(question.id, entailmentReview.questionId))
    .where(eq(entailmentReview.status, "pending"))
    .orderBy(asc(entailmentReview.createdAt), asc(entailmentReview.id))
    .limit(limit);
  return rows.map((r) => ({
    id: r.id,
    createdAt: r.createdAt,
    factCard: { id: r.factCardId, syllabusCode: r.syllabusCode, subject: r.subject, text: r.factText },
    question: { id: r.questionId, prompt: r.prompt, expectedAnswer: r.expectedAnswer },
  }));
}
