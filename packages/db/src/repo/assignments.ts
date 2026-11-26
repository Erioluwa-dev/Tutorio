import { and, asc, eq, isNull, sql } from "drizzle-orm";
import { answerTypeFor, fingerprintQuestion, keyClassFor, parentNumber, programInPrompt, type CodeLanguage, type PastItemType } from "@tutorio/core";
import type { Db } from "../client";
import { assignment, assignmentDailyUsage, assignmentItem } from "../schema/assignments";
import { concept, module, question } from "../schema";
import { pastQuestion, pastQuestionContribution } from "../schema/past-questions";
import { moduleCurriculum } from "../schema/modules-map";
import { newId } from "./ids";

export type AssignmentRow = typeof assignment.$inferSelect;
export type AssignmentItemRow = typeof assignmentItem.$inferSelect;

export async function reserveAssignmentUsage(db: Db, userId: string, mode: "guided" | "help", now: Date): Promise<boolean> {
  const limit = mode === "guided" ? 60 : 10;
  const [row] = await db.insert(assignmentDailyUsage)
    .values({ userId, mode, day: now.toISOString().slice(0, 10), used: 1 })
    .onConflictDoUpdate({
      target: [assignmentDailyUsage.userId, assignmentDailyUsage.day, assignmentDailyUsage.mode],
      set: { used: sql`${assignmentDailyUsage.used} + 1` },
      setWhere: sql`${assignmentDailyUsage.used} < ${limit}`,
    })
    .returning({ used: assignmentDailyUsage.used });
  return row !== undefined;
}

export interface TypedAssignmentQuestion {
  prompt: string;
  conceptIds: string[];
  itemType?: PastItemType;
  marks?: number | null;
  options?: { id: string; text: string }[];
  needsDiagram?: boolean;
  diagramNote?: string | null;
  language?: CodeLanguage;
}

/** Stores typed questions as private, unconfirmed assignment questions. */
export async function createTypedAssignment(db: Db, input: { userId: string; moduleId: string; title: string; uploadId?: string | null; questions: readonly TypedAssignmentQuestion[] }, now: Date): Promise<AssignmentRow | null> {
  if (input.questions.length === 0 || input.questions.length > 100) return null;
  return db.transaction(async (tx) => {
    const [link] = await tx.select({ curriculumId: moduleCurriculum.curriculumId }).from(moduleCurriculum).where(eq(moduleCurriculum.moduleId, input.moduleId));
    const [mod] = await tx.select({ domain: module.domain }).from(module).where(eq(module.id, input.moduleId));
    if (link === undefined || mod === undefined) return null;
    const validConcepts = new Set((await tx.select({ id: concept.id }).from(concept).where(eq(concept.curriculumId, link.curriculumId))).map((c) => c.id));
    if (input.questions.some((item) => item.conceptIds.length === 0 || item.conceptIds.length > 3 || item.conceptIds.some((id) => !validConcepts.has(id)))) return null;
    const id = newId();
    const title = input.title.trim().slice(0, 120);
    if (title === "") return null;
    await tx.insert(assignment).values({ id, userId: input.userId, moduleId: input.moduleId, uploadId: input.uploadId ?? null, title, status: "review", createdAt: now, updatedAt: now });
    const [top] = await tx.select({ max: sql<number>`coalesce(max(${question.position}), 0)` }).from(question).where(eq(question.curriculumId, link.curriculumId));
    for (const [position, item] of input.questions.entries()) {
      const itemType = item.itemType ?? "short_answer";
      const options = item.options ?? [];
      const qid = newId();
      const fp = fingerprintQuestion(item.prompt);
      const keyClass = keyClassFor(itemType, mod.domain, programInPrompt(item.prompt));
      const number = String(position + 1);
      await tx.insert(question).values({
        id: qid, curriculumId: link.curriculumId, conceptIds: item.conceptIds, variantGroup: `as-${fp.exact}`, difficulty: 3,
        answerType: answerTypeFor(itemType, programInPrompt(item.prompt)), prompt: item.prompt.trim(), options: options.length ? options : null,
        expectedAnswer: null, isTransfer: false, source: "assignment", verificationTier: "unverified", language: item.language ?? "python",
        position: (top?.max ?? 0) + position + 1, keyStatus: "unkeyed", keyRule: "unkeyed.no_evidence", keyUpdatedAt: now,
      });
      await tx.insert(pastQuestion).values({ questionId: qid, moduleId: input.moduleId, sourceKind: "assignment", itemType, keyClass, number, parentNumber: parentNumber(number), marks: item.marks ?? null, fingerprint: fp.exact, simhash: fp.simhash, numberTokens: fp.numberTokens, needsDiagram: item.needsDiagram ?? false, diagramNote: item.diagramNote ?? null, needsTag: false, createdAt: now, updatedAt: now });
      await tx.insert(pastQuestionContribution).values({ id: newId(), questionId: qid, userId: input.userId, paperId: null, uploadId: input.uploadId ?? null, number, createdAt: now });
      await tx.insert(assignmentItem).values({ id: newId(), assignmentId: id, position, questionId: qid, createdAt: now });
    }
    const [row] = await tx.select().from(assignment).where(eq(assignment.id, id));
    return row ?? null;
  });
}

export async function confirmAssignment(db: Db, userId: string, assignmentId: string, now: Date): Promise<boolean> {
  return db.transaction(async (tx) => {
    const [row] = await tx.select().from(assignment).where(and(eq(assignment.id, assignmentId), eq(assignment.userId, userId))).for("update");
    if (row === undefined || row.status !== "review") return false;
    const items = await tx.select({ questionId: assignmentItem.questionId, conceptIds: question.conceptIds }).from(assignmentItem).innerJoin(question, eq(question.id, assignmentItem.questionId)).where(eq(assignmentItem.assignmentId, assignmentId));
    if (items.length === 0 || items.some((item) => item.conceptIds.length === 0)) return false;
    await tx.update(pastQuestion).set({ confirmedAt: now, updatedAt: now }).where(sql`${pastQuestion.questionId} IN (${sql.join(items.map((i) => sql`${i.questionId}`), sql`, `)})`);
    await tx.update(assignment).set({ status: "ready", updatedAt: now }).where(eq(assignment.id, assignmentId));
    return true;
  });
}

export async function getAssignment(db: Db, userId: string, assignmentId: string): Promise<AssignmentRow | null> {
  const [row] = await db.select().from(assignment).where(and(eq(assignment.id, assignmentId), eq(assignment.userId, userId)));
  return row ?? null;
}

export async function listAssignments(db: Db, userId: string, moduleId: string): Promise<AssignmentRow[]> {
  return db.select().from(assignment).where(and(eq(assignment.userId, userId), eq(assignment.moduleId, moduleId))).orderBy(asc(assignment.createdAt));
}

export async function deleteAssignmentsForUpload(db: Db, userId: string, uploadId: string): Promise<number> {
  const rows = await db.delete(assignment).where(and(eq(assignment.userId, userId), eq(assignment.uploadId, uploadId))).returning({ id: assignment.id });
  return rows.length;
}

export async function listAssignmentItems(db: Db, userId: string, assignmentId: string): Promise<(AssignmentItemRow & { keyVersion: number })[]> {
  const rows = await db.select({ item: assignmentItem, keyVersion: question.keyVersion })
    .from(assignmentItem)
    .innerJoin(assignment, eq(assignment.id, assignmentItem.assignmentId))
    .innerJoin(question, eq(question.id, assignmentItem.questionId))
    .where(and(eq(assignment.id, assignmentId), eq(assignment.userId, userId)))
    .orderBy(asc(assignmentItem.position));
  return rows.map(({ item, keyVersion }) => ({ ...item, keyVersion }));
}

export async function listAssignmentReviewQuestions(db: Db, userId: string, assignmentId: string) {
  return db.select({ questionId: question.id, prompt: question.prompt, options: question.options })
    .from(assignmentItem)
    .innerJoin(assignment, eq(assignment.id, assignmentItem.assignmentId))
    .innerJoin(question, eq(question.id, assignmentItem.questionId))
    .where(and(eq(assignment.userId, userId), eq(assignment.id, assignmentId), eq(assignment.status, "review")))
    .orderBy(asc(assignmentItem.position));
}

export async function updateAssignmentMode(db: Db, userId: string, assignmentId: string, mode: "guided" | "help", now: Date): Promise<boolean> {
  const rows = await db.update(assignment).set({ mode, updatedAt: now }).where(and(eq(assignment.id, assignmentId), eq(assignment.userId, userId), eq(assignment.status, "ready"), isNull(assignment.modeLockedBy))).returning({ id: assignment.id });
  return rows.length > 0;
}

export async function markAssignmentHelpViewed(db: Db, userId: string, assignmentId: string, questionId: string, solution: { steps: string[]; finalAnswer: string | null; verified: boolean; keyVersion: number; keyStatus: string | null }, now: Date): Promise<boolean> {
  return db.transaction(async (tx) => {
    const [item] = await tx.select({ id: assignmentItem.id, workedSolution: assignmentItem.workedSolution, keyVersion: question.keyVersion, keyStatus: question.keyStatus }).from(assignmentItem).innerJoin(assignment, eq(assignment.id, assignmentItem.assignmentId)).innerJoin(question, eq(question.id, assignmentItem.questionId)).where(and(eq(assignment.id, assignmentId), eq(assignment.userId, userId), eq(assignment.status, "ready"), eq(assignmentItem.questionId, questionId))).for("update");
    if (item === undefined) return false;
    if (item.keyVersion !== solution.keyVersion || item.keyStatus !== solution.keyStatus) return false;
    if (item.workedSolution?.keyVersion === solution.keyVersion && item.workedSolution.keyStatus === solution.keyStatus) return true;
    const rows = await tx.update(assignmentItem).set({ helpViewedAt: now, workedSolution: solution }).where(eq(assignmentItem.id, item.id)).returning({ id: assignmentItem.id });
    return rows.length > 0;
  });
}

export async function getAssignmentItem(db: Db, userId: string, assignmentId: string, questionId: string): Promise<(AssignmentItemRow & { keyVersion: number }) | null> {
  const [row] = await db.select({ item: assignmentItem, keyVersion: question.keyVersion }).from(assignmentItem).innerJoin(assignment, eq(assignment.id, assignmentItem.assignmentId)).innerJoin(question, eq(question.id, assignmentItem.questionId)).where(and(eq(assignment.userId, userId), eq(assignment.id, assignmentId), eq(assignmentItem.questionId, questionId)));
  return row === undefined ? null : { ...row.item, keyVersion: row.keyVersion };
}

/** A help exposure is sticky across mode changes, so generic practice routes cannot lower its hint level. */
export async function getAssignmentQuestionState(db: Db, userId: string, questionId: string, lock = false): Promise<{ assignmentId: string; mode: "guided" | "help"; helpViewedAt: Date | null; hintsUsed: number } | null> {
  const query = db.select({ assignmentId: assignment.id, mode: assignment.mode, helpViewedAt: assignmentItem.helpViewedAt, hintsUsed: assignmentItem.hintsUsed }).from(assignmentItem).innerJoin(assignment, eq(assignment.id, assignmentItem.assignmentId)).where(and(eq(assignment.userId, userId), eq(assignmentItem.questionId, questionId), eq(assignment.status, "ready")));
  const [row] = lock ? await query.for("update") : await query;
  return row ?? null;
}
