import { and, asc, desc, eq, exists, inArray, isNotNull, isNull, or, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { legacyKeyClass, type KeyStatus, type KeyValue, type Reviewer } from "@tutorio/core";
import type { Db } from "../client";
import { attempt, materialUpload, module, question, questionReport, retiredQuestion, user } from "../schema";
import { pastQuestion, pastQuestionContribution, questionKeyEvidence, questionStem } from "../schema/past-questions";
import { EXTRACTED_SOURCES } from "./curriculum";

export type KeyReviewScope =
  | { kind: "all" }
  | { kind: "scoped"; institution: string; moduleCodes: readonly string[] | null };
const ALL: KeyReviewScope = { kind: "all" };

export function keyReviewScope(reviewer: Reviewer): KeyReviewScope {
  return reviewer.kind === "admin" ? ALL
    : { kind: "scoped", institution: reviewer.institution, moduleCodes: reviewer.moduleCodes };
}

const needsReview = inArray(question.keyStatus, ["proposed", "disputed"]);
const eligible = and(
  isNull(retiredQuestion.questionId),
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
const itemIds = sql`(select pqa.question_id from past_question pqa where pqa.alias_of = ${question.id} union all select ${question.id})`;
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
  return db.select({
    ...itemMetadata,
    status: sql<KeyQueueItem["status"]>`${question.keyStatus}`,
    preview: sql<string>`left(${question.prompt}, 200)`,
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
}

/** Already-reviewed items remain reachable for overrides, clearing and reading the decision history. */
export async function getKeyReviewTarget(db: Db, questionId: string, scope: KeyReviewScope) {
  const humanHistory = exists(db.select({ id: questionKeyEvidence.id }).from(questionKeyEvidence)
    .where(and(eq(questionKeyEvidence.questionId, question.id), eq(questionKeyEvidence.source, "human"))));
  const shared = exists(db.select({ id: contribution.id }).from(contribution)
    .where(and(eq(contribution.questionId, question.id), isNotNull(contribution.sharedAt), isNull(contribution.withdrawnAt))));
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
    rubric: question.rubric,
    rule: question.keyRule,
    marks: pastQuestion.marks,
    pinnedShared: sql<boolean>`coalesce(${pastQuestion.pinnedShared}, false)`,
    canPin: sql<boolean>`coalesce(${pastQuestion.sourceKind} = 'past_paper' and ${shared}, false)`,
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

const uploader = alias(user, "uploader");
const uploadOwner = alias(user, "upload_owner");
const actor = alias(user, "evidence_actor");

function cleanReviewNote(note: string | null, identifiers: ReadonlySet<string>): string | null {
  if (note === null) return null;
  let result = note;
  for (const identifier of [...identifiers].sort((a, b) => b.length - a.length)) {
    const escaped = identifier.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    result = result.replace(new RegExp(`(?<![\\p{L}\\p{N}])${escaped}(?![\\p{L}\\p{N}])`, "giu"), "[redacted]");
  }
  return result
    .replace(/\bhttps?:\/\/\S+|\b[\w.+%-]+@[\w.-]+\.[a-z]{2,}/gi, "[redacted]")
    .replace(/(?<![\p{L}\p{N}])@[\w.-]+/gu, "[redacted]")
    .replace(/(?<!\w)\+?\d(?:[\s().-]*\d){8,}(?!\w)/g, "[redacted]");
}

export type KeyReviewItem = NonNullable<Awaited<ReturnType<typeof getKeyReviewItem>>>;

/** Only the public review fields are returned. Identity fields stay inside note redaction. */
export async function getKeyReviewItem(db: Db, questionId: string, scope: KeyReviewScope = ALL) {
  const item = await getKeyReviewTarget(db, questionId, scope);
  if (item === null) return null;
  const [evidenceRows, reportRows, contributors] = await Promise.all([
    db.select({
      source: evidence.source, actorRole: evidence.actorRole, actorId: actor.id, actorName: actor.name, actorEmail: actor.email,
      uploadId: materialUpload.id, filename: materialUpload.fileName, storageKey: materialUpload.storageKey,
      uploaderId: uploadOwner.id, uploaderName: uploadOwner.name, uploaderEmail: uploadOwner.email,
      verdict: evidence.verdict, answer: evidence.answer, marking: evidence.marking,
      note: evidence.note, createdAt: evidence.createdAt, withdrawnAt: evidence.withdrawnAt,
    })
      .from(evidence)
      .leftJoin(materialUpload, eq(evidence.uploadId, materialUpload.id))
      .leftJoin(uploadOwner, eq(materialUpload.userId, uploadOwner.id))
      .leftJoin(actor, eq(evidence.actorId, actor.id))
      .where(eq(evidence.questionId, questionId))
      .orderBy(asc(evidence.createdAt), asc(evidence.id)),
    db.select({
      reason: questionReport.reason, note: questionReport.note, createdAt: questionReport.createdAt,
      reporterId: user.id, reporterName: user.name, reporterEmail: user.email,
    })
      .from(questionReport)
      .innerJoin(user, eq(questionReport.userId, user.id))
      .where(and(eq(questionReport.questionId, questionId), eq(questionReport.status, "open")))
      .orderBy(asc(questionReport.createdAt), asc(questionReport.id)),
    db.selectDistinct({
      id: uploader.id, name: uploader.name, email: uploader.email, uploadId: materialUpload.id,
      filename: materialUpload.fileName, storageKey: materialUpload.storageKey,
    })
      .from(contribution)
      .innerJoin(pastQuestion, eq(pastQuestion.questionId, contribution.questionId))
      .innerJoin(uploader, eq(contribution.userId, uploader.id))
      .leftJoin(materialUpload, eq(contribution.uploadId, materialUpload.id))
      .where(or(eq(contribution.questionId, questionId), eq(pastQuestion.aliasOf, questionId))),
  ]);
  const identifiers = new Set([
    ...contributors.flatMap((row) => Object.values(row)),
    ...evidenceRows.flatMap((row) => [
      row.actorId, row.actorName, row.actorEmail, row.uploadId, row.filename, row.storageKey,
      row.uploaderId, row.uploaderName, row.uploaderEmail,
    ]),
    ...reportRows.flatMap((row) => [row.reporterId, row.reporterName, row.reporterEmail]),
  ].flatMap((text) => text === null || text.trim() === "" ? [] : [text.trim()]));
  let solve = 0;
  return {
    ...item,
    evidence: evidenceRows.map((row) => {
      const label = row.source === "solve" ? `Solver ${String(++solve)}`
        : row.source === "human" ? row.actorRole === "admin" ? "Admin" : "Teacher"
        : row.source === "tool" ? item.keyClass === "code" ? "Code checker" : "Maths checker"
        : labels[row.source];
      const value: KeyValue | null = row.answer !== null ? { kind: "answer", answer: row.answer }
        : row.marking !== null ? { kind: "marking", scheme: row.marking } : null;
      return { label, verdict: row.verdict, value, note: cleanReviewNote(row.note, identifiers), createdAt: row.createdAt, withdrawnAt: row.withdrawnAt };
    }),
    reports: reportRows.map(({ reason, note, createdAt }) => ({ reason, note: cleanReviewNote(note, identifiers), createdAt })),
  };
}

/** Review and sharing changes take the module lock before locking an extracted question. */
export async function lockPastQuestionModule(tx: Db, questionId: string): Promise<void> {
  const [item] = await tx.select({ moduleId: pastQuestion.moduleId }).from(pastQuestion).where(eq(pastQuestion.questionId, questionId));
  if (item !== undefined) {
    await tx.select({ id: module.id }).from(module).where(eq(module.id, item.moduleId)).for("no key update");
  }
}
