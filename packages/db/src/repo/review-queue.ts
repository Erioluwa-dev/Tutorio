import { and, asc, desc, eq, exists, inArray, isNotNull, isNull, or, sql } from "drizzle-orm";
import { legacyKeyClass, type KeyStatus, type KeyValue, type Reviewer } from "@tutorio/core";
import type { Db } from "../client";
import { attempt, curriculum, module, question, questionReport, retiredQuestion } from "../schema";
import { pastQuestion, pastQuestionContribution, questionKeyEvidence, questionStem } from "../schema/past-questions";
import { EXTRACTED_SOURCES } from "./curriculum";
import { questionFamily } from "./keys";
import { activePastQuestionShare } from "./past-questions";
import { redactMarking, reviewRedactors } from "./review-privacy";

export { REVIEW_REDACTION } from "./review-privacy";

const readSnapshot = { isolationLevel: "repeatable read", accessMode: "read only" } as const;

export type KeyReviewScope =
  | { kind: "all" }
  | { kind: "scoped"; institution: string; moduleCodes: readonly string[] | null };
const ALL: KeyReviewScope = { kind: "all" };

export function keyReviewScope(reviewer: Reviewer): KeyReviewScope {
  return reviewer.kind === "admin" ? ALL
    : { kind: "scoped", institution: reviewer.institution, moduleCodes: reviewer.moduleCodes };
}

const needsReview = inArray(question.keyStatus, ["proposed", "disputed"]);
// Questions of a student's private overlay (D-42) are never reviewed by staff: only that student can see them.
const notOverlay = sql`not exists (select 1 from ${curriculum} where ${curriculum.id} = ${question.curriculumId} and ${curriculum.ownerUserId} is not null)`;
const eligible = and(
  isNull(retiredQuestion.questionId),
  notOverlay,
  or(
    and(isNull(pastQuestion.questionId), sql`${question.source} not in (${sql.join(EXTRACTED_SOURCES.map((source) => sql`${source}`), sql`, `)})`),
    and(isNotNull(pastQuestion.confirmedAt), isNull(pastQuestion.aliasOf), isNull(pastQuestion.scrubbedAt)),
  ),
);

function inScope(scope: KeyReviewScope) {
  if (scope.kind === "all") return undefined;
  return and(eq(module.institution, scope.institution),
    scope.moduleCodes === null ? undefined : inArray(module.code, [...scope.moduleCodes]));
}

const itemMetadata = {
  questionId: question.id,
  module: { institution: module.institution, code: module.code },
  number: pastQuestion.number,
  year: pastQuestion.year,
  status: question.keyStatus,
};

const contribution = pastQuestionContribution;
const itemIds = questionFamily(sql`${question.id}`);
// A student who contributed and attempted, including on an alias, counts once.
const studentsAffected = sql<number>`(
  select count(*)::int from (
    select ${attempt.userId} from ${attempt} where ${attempt.questionId} in ${itemIds}
    union
    select ${contribution.userId} from ${contribution}
      where ${contribution.questionId} in ${itemIds} and ${contribution.withdrawnAt} is null
  ) affected
)`;
const dateMapper = { mapFromDriverValue: (value: string | Date | null) => value === null ? null : new Date(value) };
const lastEvidenceAt = sql<Date | null>`(
  select max(${questionKeyEvidence.createdAt}) from ${questionKeyEvidence} where ${questionKeyEvidence.questionId} = ${question.id}
)`.mapWith(dateMapper);

export interface KeyQueueItem {
  questionId: string;
  module: { institution: string; code: string } | null;
  number: string | null;
  year: number | null;
  status: Extract<KeyStatus, "proposed" | "disputed">;
  preview: string;
  studentsAffected: number;
  lastEvidenceAt: Date | null;
}

export async function listKeyReviewQueue(
  db: Db,
  scope: KeyReviewScope,
  page: { limit: number; offset: number },
): Promise<KeyQueueItem[]> {
  return db.transaction(async (tx) => {
    const rows = await tx.select({
      ...itemMetadata,
      status: sql<KeyQueueItem["status"]>`${question.keyStatus}`,
      preview: question.prompt,
      studentsAffected,
      lastEvidenceAt,
    })
      .from(question)
      .leftJoin(pastQuestion, eq(pastQuestion.questionId, question.id))
      .leftJoin(module, eq(module.id, pastQuestion.moduleId))
      .leftJoin(retiredQuestion, eq(retiredQuestion.questionId, question.id))
      .where(and(eligible, needsReview, inScope(scope)))
      .orderBy(desc(studentsAffected), asc(sql`coalesce(${lastEvidenceAt}, ${question.keyUpdatedAt}, ${pastQuestion.createdAt})`), asc(question.id))
      .limit(page.limit)
      .offset(page.offset);
    const redactor = await reviewRedactors(tx, rows.map(({ questionId }) => questionId));
    return rows.map((row) => {
      const redact = redactor(row.questionId);
      return { ...row, number: row.number === null ? null : redact(row.number), preview: Array.from(redact(row.preview)).slice(0, 200).join("") };
    });
  }, readSnapshot);
}

/** Already-reviewed items remain reachable for overrides, clearing and reading the decision history. */
export async function getKeyReviewTarget(db: Db, questionId: string, scope: KeyReviewScope) {
  const humanHistory = exists(db.select({ id: questionKeyEvidence.id }).from(questionKeyEvidence)
    .where(and(eq(questionKeyEvidence.questionId, question.id), eq(questionKeyEvidence.source, "human"))));
  const lastHumanDecisionAt = sql<Date | null>`(
    select max(${questionKeyEvidence.createdAt}) from ${questionKeyEvidence}
    where ${questionKeyEvidence.questionId} = ${question.id} and ${questionKeyEvidence.source} = 'human'
      and ${questionKeyEvidence.withdrawnAt} is null
  )`.mapWith(dateMapper);
  const [item] = await db.select({
    ...itemMetadata,
    lastHumanDecisionAt,
    prompt: question.prompt,
    stem: questionStem.text,
    options: question.options,
    answerType: question.answerType,
    keyClass: pastQuestion.keyClass,
    expectedAnswer: question.expectedAnswer,
    currentMarking: question.keyMarking,
    rubric: question.rubric,
    rule: question.keyRule,
    marks: pastQuestion.marks,
    pinnedShared: sql<boolean>`coalesce(${pastQuestion.pinnedShared}, false)`,
    canPin: sql<boolean>`coalesce(${pastQuestion.sourceKind} = 'past_paper' and ${activePastQuestionShare}, false)`,
  })
    .from(question)
    .leftJoin(pastQuestion, eq(pastQuestion.questionId, question.id))
    .leftJoin(module, eq(module.id, pastQuestion.moduleId))
    .leftJoin(questionStem, eq(questionStem.id, pastQuestion.stemId))
    .leftJoin(retiredQuestion, eq(retiredQuestion.questionId, question.id))
    .where(and(eq(question.id, questionId), eligible, inScope(scope), or(needsReview, humanHistory)));
  if (item === undefined) return null;
  return { ...item, keyClass: item.keyClass ?? legacyKeyClass(item.answerType) };
}

const evidence = questionKeyEvidence;
const labels = {
  mark_scheme: "Mark scheme",
  ai_review: "AI reviewer",
  ai_marking_points: "AI marking points",
} as const;

export type KeyReviewItem = NonNullable<Awaited<ReturnType<typeof getKeyReviewItem>>>;

/** Authorize the question first, then anonymize its text in a consistent database snapshot. */
export async function getKeyReviewItem(db: Db, questionId: string, scope: KeyReviewScope = ALL) {
  return db.transaction(async (tx) => {
    const item = await getKeyReviewTarget(tx, questionId, scope);
    if (item === null) return null;
    const [evidenceRows, reports, redactor] = await Promise.all([
      tx.select({
        source: evidence.source, actorRole: evidence.actorRole,
        verdict: evidence.verdict, answer: evidence.answer, marking: evidence.marking,
        note: evidence.note, createdAt: evidence.createdAt, withdrawnAt: evidence.withdrawnAt,
      }).from(evidence).where(or(
        eq(evidence.questionId, questionId),
        and(eq(evidence.source, "human"), sql`${evidence.questionId} in ${questionFamily(questionId)}`),
      )).orderBy(asc(evidence.createdAt), asc(evidence.id)),
      tx.select({ reason: questionReport.reason, note: questionReport.note, createdAt: questionReport.createdAt })
        .from(questionReport)
        .where(and(sql`${questionReport.questionId} in ${questionFamily(questionId)}`, eq(questionReport.status, "open")))
        .orderBy(asc(questionReport.createdAt), asc(questionReport.id)),
      reviewRedactors(tx, [questionId]),
    ]);
    const text = redactor(questionId);
    const optional = (value: string | null) => value === null ? null : text(value);
    const { expectedAnswer, rubric, currentMarking, options, prompt, stem, number, ...metadata } = item;
    let solve = 0;
    return {
      ...metadata,
      number: optional(number),
      prompt: text(prompt),
      stem: optional(stem),
      expectedAnswer: optional(expectedAnswer),
      currentMarking: currentMarking === null ? null : redactMarking(currentMarking, text),
      rubric: rubric === null ? null : {
        partial_min: rubric.partial_min,
        must_include: rubric.must_include.map(({ description }, i) => ({ id: String(i + 1), description: text(description) })),
      },
      options: options?.map(({ id, text: label }) => {
        const safeId = text(id);
        return { id: id === safeId ? id : null, text: text(label) };
      }) ?? null,
      evidence: evidenceRows.map((row) => {
        const label = row.source === "solve" ? `Solver ${String(++solve)}`
          : row.source === "human" ? row.actorRole === "admin" ? "Admin" : "Teacher"
          : row.source === "tool" ? item.keyClass === "code" ? "Code checker" : "Maths checker"
          : labels[row.source];
        const value: KeyValue | null = row.answer !== null ? { kind: "answer", answer: text(row.answer) }
          : row.marking !== null ? { kind: "marking", scheme: redactMarking(row.marking, text) } : null;
        return { label, verdict: row.verdict, value, note: optional(row.note), createdAt: row.createdAt, withdrawnAt: row.withdrawnAt };
      }),
      reports: reports.map(({ reason, note, createdAt }) => ({ reason, note: optional(note), createdAt })),
    };
  }, readSnapshot);
}
