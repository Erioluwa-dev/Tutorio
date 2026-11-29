import { eq, inArray, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import type { MarkingScheme } from "@tutorio/core";
import type { Db } from "../client";
import { materialUpload, questionReport, user } from "../schema";
import { pastQuestion, pastQuestionContribution, questionKeyEvidence } from "../schema/past-questions";

export const REVIEW_REDACTION = "[redacted]";

type Redact = (text: string) => string;
const actor = alias(user, "evidence_actor");
const uploader = alias(user, "upload_owner");
const contributionTarget = sql<string>`coalesce(${pastQuestion.aliasOf}, ${pastQuestion.questionId})`;
const reportTarget = sql<string>`coalesce(${pastQuestion.aliasOf}, ${questionReport.questionId})`;
const evidenceTarget = sql<string>`coalesce(${pastQuestion.aliasOf}, ${questionKeyEvidence.questionId})`;

function createRedactor(identifiers: ReadonlySet<string>): Redact {
  const expressions = [...identifiers].sort((a, b) => b.length - a.length).map((identifier) => {
    const escaped = identifier.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/\s+/g, "\\s+");
    return new RegExp(`(?<![\\p{L}\\p{N}])${escaped}(?![\\p{L}\\p{N}])`, "giu");
  });
  return (text) => {
    let redacted = text;
    for (const expression of expressions) redacted = redacted.replace(expression, REVIEW_REDACTION);
    return redacted
      .replace(/\bhttps?:\/\/\S+|\b[\w.+%-]+@[\w.-]+\.[a-z]{2,}/gi, REVIEW_REDACTION)
      .replace(/(?<![\p{L}\p{N}])@[\w.-]+/gu, REVIEW_REDACTION)
      .replace(/(?<!\w)(?:\+\d(?:[\p{Zs}\t().-]*\d){7,14}|(?:0|234[\p{Zs}\t().-]*)[789](?:[\p{Zs}\t().-]*\d){9}|(?:\(\d{3}\)|\d{3})[ .-]\d{3}[ .-]\d{4})(?!\w)/gu, REVIEW_REDACTION);
  };
}

const genericRedactor = createRedactor(new Set());

/** Looks up identities only for a page of questions already authorized by the review query. */
export async function reviewRedactors(db: Db, questionIds: string[]): Promise<(questionId: string) => Redact> {
  if (questionIds.length === 0) return () => genericRedactor;
  const [contributors, reports, evidence] = await Promise.all([
    db.selectDistinct({
      questionId: contributionTarget,
      id: user.id, name: user.name, email: user.email,
      uploadId: materialUpload.id, filename: materialUpload.fileName, storageKey: materialUpload.storageKey,
    })
      .from(pastQuestionContribution)
      .innerJoin(pastQuestion, eq(pastQuestion.questionId, pastQuestionContribution.questionId))
      .innerJoin(user, eq(pastQuestionContribution.userId, user.id))
      .leftJoin(materialUpload, eq(pastQuestionContribution.uploadId, materialUpload.id))
      .where(inArray(contributionTarget, questionIds)),
    db.selectDistinct({ questionId: reportTarget, id: user.id, name: user.name, email: user.email })
      .from(questionReport)
      .leftJoin(pastQuestion, eq(pastQuestion.questionId, questionReport.questionId))
      .innerJoin(user, eq(questionReport.userId, user.id))
      .where(inArray(reportTarget, questionIds)),
    db.selectDistinct({
      questionId: evidenceTarget,
      actorId: actor.id, actorName: actor.name, actorEmail: actor.email,
      uploaderId: uploader.id, uploaderName: uploader.name, uploaderEmail: uploader.email,
      uploadId: materialUpload.id, filename: materialUpload.fileName, storageKey: materialUpload.storageKey,
    })
      .from(questionKeyEvidence)
      .leftJoin(pastQuestion, eq(pastQuestion.questionId, questionKeyEvidence.questionId))
      .leftJoin(actor, eq(questionKeyEvidence.actorId, actor.id))
      .leftJoin(materialUpload, eq(questionKeyEvidence.uploadId, materialUpload.id))
      .leftJoin(uploader, eq(materialUpload.userId, uploader.id))
      .where(inArray(evidenceTarget, questionIds)),
  ]);
  const grouped = new Map<string, Set<string>>();
  for (const { questionId, ...fields } of [...contributors, ...reports, ...evidence]) {
    const identifiers = grouped.get(questionId) ?? new Set<string>();
    for (const value of Object.values(fields)) {
      if (value !== null && value.trim() !== "") identifiers.add(value.trim());
    }
    grouped.set(questionId, identifiers);
  }
  const redactors = new Map([...grouped].map(([questionId, identifiers]) => [questionId, createRedactor(identifiers)]));
  return (questionId) => redactors.get(questionId) ?? genericRedactor;
}

export function redactMarking(scheme: MarkingScheme, text: Redact): MarkingScheme {
  return {
    partial_min: scheme.partial_min,
    points: scheme.points.map(({ description, marks }, i) => ({ id: `p${String(i + 1)}`, description: text(description), marks })),
  };
}
