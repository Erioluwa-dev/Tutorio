import { and, asc, eq, gte, inArray, isNotNull, isNull, ne, or, sql, type SQL } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import {
  answerTypeFor,
  checkItemFields,
  fingerprintQuestion,
  keyClassFor,
  keyCountsForMastery,
  parentNumber,
  printedAnswerToKey,
  programInPrompt,
  sameQuestion,
  PRINTED_ANSWER_MAX_CHARS,
  type AnswerType,
  type CodeLanguage,
  type KeyClass,
  type KeyStatus,
  type PastItemType,
  type Question,
} from "@tutorio/core";
import type { Db } from "../client";
import { agentRun, attempt, concept, course, hintEvent, materialUpload, module, moduleEnrolment, question, questionFlag, questionReport, retiredQuestion } from "../schema";
import { markSchemeLink } from "../schema/key-jobs";
import { moduleConcept } from "../schema/modules-map";
import { pastPaper, pastQuestion, pastQuestionContribution, questionKeyEvidence, questionStem } from "../schema/past-questions";
import { EXTRACTED_SOURCES, toCoreQuestion } from "./curriculum";
import { newId } from "./ids";
import { addKeyEvidenceTx, clearExtractedUploadRunOutput, lockKeyQuestionRowsTx, questionFamily, recomputeKeyStatusTx, withdrawKeyEvidence } from "./keys";
import { lockModuleRowsTx } from "./modules";
import { clearAgentRunOutput } from "./telemetry";

/**
 * Past-paper and assignment items (E-006 created this file with the visibility helpers; E-005 owns it for the paper
 * and item lifecycle).
 *
 * Who can see an extracted item (D-14, D-21, `12` section 5). It must be confirmed, not scrubbed and not an alias, and:
 * - the student holds an active contribution to it (their own paper or assignment), or to a row merged into it, or
 * - it is a past-paper item someone has shared (an active shared contribution, or a reviewer pinned a row that was
 *   shared) and the student is enrolled in its module. Assignment items are never shared.
 */
function visibleTo(userId: string, allowShared = true): SQL {
  // The row itself, or any row that was merged into it (a student's later copy of the same question).
  const own = activeQuestionClaim(sql`${pastQuestion.questionId}`, userId);
  const sharedVisible = and(eq(pastQuestion.sourceKind, "past_paper"), sharedPastQuestion, enrolledInItemModule(userId));
  const notRetired = sql`not exists (select 1 from ${retiredQuestion} where ${retiredQuestion.questionId} = ${pastQuestion.questionId})`;
  return and(isNotNull(pastQuestion.confirmedAt), isNull(pastQuestion.scrubbedAt), isNull(pastQuestion.aliasOf), notRetired,
    allowShared ? or(own, sharedVisible) : own) as SQL;
}

const enrolledInItemModule = (userId: string) =>
  sql`exists (select 1 from ${moduleEnrolment} where ${moduleEnrolment.userId} = ${userId} and ${moduleEnrolment.moduleId} = ${pastQuestion.moduleId})`;

const activeQuestionClaim = (id: string | SQL, userId?: string) => sql`exists (select 1 from ${pastQuestionContribution}
  where ${pastQuestionContribution.questionId} in ${questionFamily(id)} and ${pastQuestionContribution.withdrawnAt} is null
  ${userId === undefined ? sql`` : sql`and ${pastQuestionContribution.userId} = ${userId}`})`;

const activeShare = (excludingPaperId?: string) => sql`exists (select 1 from ${pastQuestionContribution}
  where ${pastQuestionContribution.questionId} in ${questionFamily(sql`${pastQuestion.questionId}`)}
    and ${pastQuestionContribution.sharedAt} is not null and ${pastQuestionContribution.withdrawnAt} is null
    ${excludingPaperId === undefined ? sql`` : sql`and ${pastQuestionContribution.paperId} is distinct from ${excludingPaperId}`})`;

// A pin only extends a prior share. Withdrawn contributions retain its provenance.
const pinnedPastQuestion = and(eq(pastQuestion.pinnedShared, true), sql`exists (select 1 from ${pastQuestionContribution}
  where ${pastQuestionContribution.questionId} in ${questionFamily(sql`${pastQuestion.questionId}`)}
    and ${pastQuestionContribution.sharedAt} is not null)`);
export const activePastQuestionShare = activeShare();
export const sharedPastQuestion = or(pinnedPastQuestion, activePastQuestionShare);

/**
 * The extracted items of a curriculum this student can see, in core shape, for merging into their copy of the
 * curriculum (never into the shared cache). A shared stem is put in front of the prompt. With `countingOnly`, only
 * items whose key counts for mastery and that can be answered without a picture or a missing concept tag.
 */
export async function listVisibleExtraQuestions(db: Db, userId: string, curriculumId: string, opts: { countingOnly?: boolean; includeAssignments?: boolean } = {}): Promise<Question[]> {
  const rows = await db
    .select({ q: question, keyClass: pastQuestion.keyClass, needsDiagram: pastQuestion.needsDiagram, needsTag: pastQuestion.needsTag, stem: questionStem.text })
    .from(pastQuestion)
    .innerJoin(question, eq(question.id, pastQuestion.questionId))
    .leftJoin(questionStem, eq(questionStem.id, pastQuestion.stemId))
    .where(and(eq(question.curriculumId, curriculumId), inArray(question.source, opts.includeAssignments === false ? ["past_paper"] : [...EXTRACTED_SOURCES]), visibleTo(userId)))
    .orderBy(asc(question.position), asc(question.id));
  return rows
    .filter((r) => r.q.conceptIds.length > 0)
    .filter((r) => opts.countingOnly !== true || (!r.needsDiagram && !r.needsTag && keyCountsForMastery(r.q.keyStatus, r.keyClass)))
    .map((r) => toCoreQuestion(r.q, { keyClass: r.keyClass, stem: r.stem }));
}

export interface VisibleBlueprintItem {
  questionId: string;
  conceptIds: string[];
  marks: number | null;
  itemType: PastItemType;
  year: number | null;
  paperKey: string;
}

/** Confirmed, visible past-paper appearances for blueprinting; assignments, drafts, retired items and hidden copies stay out. */
export async function listVisibleBlueprintItems(db: Db, userId: string, moduleId: string): Promise<VisibleBlueprintItem[]> {
  const owned = and(eq(pastQuestionContribution.userId, userId), isNull(pastQuestionContribution.withdrawnAt));
  const shared = and(
    isNotNull(pastQuestionContribution.sharedAt),
    or(isNull(pastQuestionContribution.withdrawnAt), eq(pastQuestion.pinnedShared, true)),
    sql`exists (select 1 from ${moduleEnrolment} where ${moduleEnrolment.userId} = ${userId} and ${moduleEnrolment.moduleId} = ${pastQuestion.moduleId})`,
  );
  const direct = await db
    .select({
      questionId: question.id,
      conceptIds: question.conceptIds,
      marks: pastQuestion.marks,
      itemType: pastQuestion.itemType,
      year: pastPaper.year,
      paperKey: pastPaper.id,
    })
    .from(pastQuestion)
    .innerJoin(question, eq(question.id, pastQuestion.questionId))
    .innerJoin(pastQuestionContribution, and(eq(pastQuestionContribution.questionId, pastQuestion.questionId), or(owned, shared)))
    .innerJoin(pastPaper, eq(pastPaper.id, pastQuestionContribution.paperId))
    .leftJoin(retiredQuestion, eq(retiredQuestion.questionId, question.id))
    .where(and(
      eq(pastQuestion.moduleId, moduleId),
      isNull(pastQuestion.aliasOf),
      eq(pastQuestion.sourceKind, "past_paper"),
      eq(pastPaper.status, "confirmed"),
      isNotNull(pastPaper.confirmedAt),
      isNull(retiredQuestion.questionId),
      isNotNull(pastQuestion.confirmedAt),
      isNull(pastQuestion.scrubbedAt),
    ))
    .orderBy(asc(pastPaper.year), asc(pastPaper.id), asc(question.position), asc(question.id));

  // A student's eligible duplicate can be a hidden alias of the canonical question. It still represents an
  // appearance in their paper, but must use the canonical concept id for deduping with other copies in that paper.
  const aliasPastQuestion = alias(pastQuestion, "blueprint_alias_past_question");
  const aliasQuestion = alias(question, "blueprint_alias_question");
  const aliasContribution = alias(pastQuestionContribution, "blueprint_alias_contribution");
  const aliasPaper = alias(pastPaper, "blueprint_alias_paper");
  const aliasRetired = alias(retiredQuestion, "blueprint_alias_retired");
  const aliasOwned = and(eq(aliasContribution.userId, userId), isNull(aliasContribution.withdrawnAt));
  const aliasShared = and(
    isNotNull(aliasContribution.sharedAt),
    or(isNull(aliasContribution.withdrawnAt), eq(aliasPastQuestion.pinnedShared, true)),
    sql`exists (select 1 from ${moduleEnrolment} where ${moduleEnrolment.userId} = ${userId} and ${moduleEnrolment.moduleId} = ${aliasPastQuestion.moduleId})`,
  );
  const aliases = await db
    .select({
      questionId: question.id,
      conceptIds: aliasQuestion.conceptIds,
      marks: aliasPastQuestion.marks,
      itemType: aliasPastQuestion.itemType,
      year: aliasPaper.year,
      paperKey: aliasPaper.id,
    })
    .from(pastQuestion)
    .innerJoin(question, eq(question.id, pastQuestion.questionId))
    .innerJoin(aliasPastQuestion, eq(aliasPastQuestion.aliasOf, pastQuestion.questionId))
    .innerJoin(aliasQuestion, eq(aliasQuestion.id, aliasPastQuestion.questionId))
    .innerJoin(aliasContribution, and(eq(aliasContribution.questionId, aliasPastQuestion.questionId), or(aliasOwned, aliasShared)))
    .innerJoin(aliasPaper, eq(aliasPaper.id, aliasContribution.paperId))
    .leftJoin(retiredQuestion, eq(retiredQuestion.questionId, question.id))
    .leftJoin(aliasRetired, eq(aliasRetired.questionId, aliasQuestion.id))
    .where(and(
      eq(pastQuestion.moduleId, moduleId),
      isNull(pastQuestion.aliasOf),
      eq(pastQuestion.sourceKind, "past_paper"),
      isNotNull(pastQuestion.confirmedAt),
      isNull(pastQuestion.scrubbedAt),
      isNull(retiredQuestion.questionId),
      eq(aliasPastQuestion.moduleId, moduleId),
      eq(aliasPastQuestion.sourceKind, "past_paper"),
      isNotNull(aliasPastQuestion.confirmedAt),
      isNull(aliasPastQuestion.scrubbedAt),
      isNull(aliasRetired.questionId),
      eq(aliasPaper.status, "confirmed"),
      isNotNull(aliasPaper.confirmedAt),
    ))
    .orderBy(asc(aliasPaper.year), asc(aliasPaper.id), asc(aliasQuestion.position), asc(aliasQuestion.id));

  const byAppearance = new Map<string, VisibleBlueprintItem>();
  for (const item of [...direct, ...aliases]) {
    const key = `${item.questionId}\u0000${item.paperKey}`;
    if (!byAppearance.has(key)) byAppearance.set(key, item);
  }
  return [...byAppearance.values()];
}

/**
 * Whether the student may see (and so answer or report) a question. Extracted items follow `visibleTo`; an authored
 * or generated question is visible when the student has a course on its curriculum.
 */
export async function canSeeQuestion(db: Db, userId: string, questionId: string): Promise<boolean> {
  const [q] = await db.select({ source: question.source, curriculumId: question.curriculumId }).from(question).where(eq(question.id, questionId));
  if (q === undefined) return false;
  if ((EXTRACTED_SOURCES as readonly string[]).includes(q.source)) {
    const [row] = await db
      .select({ id: pastQuestion.questionId })
      .from(pastQuestion)
      .where(and(eq(pastQuestion.questionId, questionId), visibleTo(userId)));
    return row !== undefined;
  }
  const [owned] = await db
    .select({ id: course.id })
    .from(course)
    .where(and(eq(course.userId, userId), eq(course.curriculumId, q.curriculumId)))
    .limit(1);
  return owned !== undefined;
}

// ---------- papers ----------

export type PaperRow = typeof pastPaper.$inferSelect;
export type PaperStatus = PaperRow["status"];

/** The paper row of an upload, created once (a repeated call returns the existing row). */
export async function createPastPaper(
  db: Db,
  input: { uploadId: string; userId: string; moduleId: string; status: "extracting" | "awaiting_map" },
  now: Date,
): Promise<PaperRow> {
  await db
    .insert(pastPaper)
    .values({ id: newId(), uploadId: input.uploadId, userId: input.userId, moduleId: input.moduleId, status: input.status, createdAt: now, updatedAt: now })
    .onConflictDoNothing({ target: pastPaper.uploadId });
  const [row] = await db.select().from(pastPaper).where(eq(pastPaper.uploadId, input.uploadId));
  if (row === undefined) throw new Error("past paper insert returned no row");
  return row;
}

export async function getPaperForUser(db: Db, userId: string, paperId: string): Promise<PaperRow | null> {
  const [row] = await db.select().from(pastPaper).where(and(eq(pastPaper.id, paperId), eq(pastPaper.userId, userId)));
  return row ?? null;
}

export interface PaperSharingChange {
  merged: number;
  split: number;
}

export async function setPaperSharing(db: Db, userId: string, paperId: string, on: boolean, now: Date): Promise<PaperSharingChange | null> {
  return db.transaction(async (tx) => {
    const before = await getPaperForUser(tx, userId, paperId);
    if (before === null) return null;
    await lockModuleRowsTx(tx, [before.moduleId]);
    const [owned] = await tx.select({ paper: pastPaper }).from(pastPaper)
      .innerJoin(materialUpload, and(
        eq(materialUpload.id, pastPaper.uploadId), eq(materialUpload.userId, userId),
        eq(materialUpload.moduleId, pastPaper.moduleId), eq(materialUpload.kind, "past_paper"),
      ))
      .where(and(eq(pastPaper.id, paperId), eq(pastPaper.userId, userId)));
    if (owned === undefined) return null;
    const paper = owned.paper;
    if (paper.shareRequested === on) return { merged: 0, split: 0 };
    await tx.update(pastPaper).set({ shareRequested: on, updatedAt: now }).where(eq(pastPaper.id, paper.id));
    return paper.status === "confirmed" ? applyPaperSharingTx(tx, paper, on, now) : { merged: 0, split: 0 };
  });
}

export async function getPaperById(db: Db, paperId: string): Promise<PaperRow | null> {
  const [row] = await db.select().from(pastPaper).where(eq(pastPaper.id, paperId));
  return row ?? null;
}

export async function getPaperByUpload(db: Db, userId: string, uploadId: string): Promise<PaperRow | null> {
  const [row] = await db.select().from(pastPaper).where(and(eq(pastPaper.uploadId, uploadId), eq(pastPaper.userId, userId)));
  return row ?? null;
}

export interface PaperListRow extends PaperRow {
  fileName: string;
}

/** The student's papers in a module, newest first. */
export async function listPapers(db: Db, userId: string, moduleId: string): Promise<PaperListRow[]> {
  const rows = await db
    .select({ paper: pastPaper, fileName: materialUpload.fileName })
    .from(pastPaper)
    .innerJoin(materialUpload, eq(materialUpload.id, pastPaper.uploadId))
    .where(and(eq(pastPaper.userId, userId), eq(pastPaper.moduleId, moduleId)))
    .orderBy(sql`${pastPaper.createdAt} desc`, asc(pastPaper.id));
  return rows.map((r) => ({ ...r.paper, fileName: r.fileName }));
}

export async function updatePaperStatus(db: Db, paperId: string, patch: { status: PaperStatus; noteCode?: string | null }, now: Date): Promise<void> {
  await db
    .update(pastPaper)
    .set({ status: patch.status, noteCode: patch.noteCode ?? null, updatedAt: now })
    .where(eq(pastPaper.id, paperId));
}

/** Failed papers go back to `extracting` so a retry can enqueue the job again. Returns false when the paper is not failed. */
export async function resetFailedPaper(db: Db, userId: string, paperId: string, now: Date): Promise<boolean> {
  const rows = await db
    .update(pastPaper)
    .set({ status: "extracting", noteCode: null, updatedAt: now })
    .where(and(eq(pastPaper.id, paperId), eq(pastPaper.userId, userId), eq(pastPaper.status, "failed")))
    .returning({ id: pastPaper.id });
  return rows.length > 0;
}

/** Papers waiting for their module's map, once the module has one (the sweep re-enqueues these). */
export async function listPapersReadyToExtract(db: Db, limit: number): Promise<PaperRow[]> {
  const rows = await db
    .select({ paper: pastPaper })
    .from(pastPaper)
    .where(
      and(
        eq(pastPaper.status, "awaiting_map"),
        sql`exists (select 1 from module_curriculum mc where mc.module_id = ${pastPaper.moduleId})`,
      ),
    )
    .orderBy(asc(pastPaper.createdAt))
    .limit(limit);
  return rows.map((r) => r.paper);
}

// ---------- storing an extraction ----------

export interface NewPaperItem {
  /** Normalised (`1b(ii)`). */
  number: string;
  stemKey: string | null;
  prompt: string;
  itemType: PastItemType;
  marks: number | null;
  options: { id: string; text: string }[];
  language: CodeLanguage;
  diagramNote: string | null;
  needsDiagram: boolean;
  conceptIds: string[];
  /** The answer printed on the paper (an option id for multiple choice). Held on the draft until the student confirms. */
  printedAnswer: string | null;
}

export interface PaperExtractionInput {
  paperId: string;
  curriculumId: string;
  meta: { year: number | null; session: string | null; semester: "first" | "second" | null; label: string | null };
  stems: readonly { key: string; text: string }[];
  items: readonly NewPaperItem[];
}

/** Text the fingerprint is computed over: the shared stem (when there is one) and the item's own prompt. */
const printOf = (stem: string | null, prompt: string): string => (stem === null || stem === "" ? prompt : `${stem}\n${prompt}`);

/**
 * Stores what extraction found as private, unconfirmed, `unkeyed` draft items, and moves the paper to review. Does
 * nothing (false) unless the paper is still `extracting` with no items, so a job that runs twice stores once.
 */
export async function storePaperExtraction(db: Db, input: PaperExtractionInput, now: Date): Promise<boolean> {
  return db.transaction(async (tx) => {
    const before = await getPaperById(tx, input.paperId);
    if (before === null) return false;
    await lockModuleRowsTx(tx, [before.moduleId]);
    const [paper] = await tx.select().from(pastPaper).where(eq(pastPaper.id, input.paperId)).for("update");
    if (paper === undefined || paper.status !== "extracting" || paper.itemCount > 0) return false;
    const [mod] = await tx.select({ domain: module.domain }).from(module).where(eq(module.id, paper.moduleId));
    const domain = mod?.domain ?? "other";

    const stemIds = new Map<string, string>();
    const stemText = new Map<string, string>();
    for (const s of input.stems) {
      const id = newId();
      stemIds.set(s.key, id);
      stemText.set(s.key, s.text);
      await tx.insert(questionStem).values({ id, moduleId: paper.moduleId, text: s.text, createdAt: now });
    }
    const [top] = await tx.select({ max: sql<number>`coalesce(max(${question.position}), 0)` }).from(question).where(eq(question.curriculumId, input.curriculumId));
    let position = top?.max ?? 0;

    for (const item of input.items) {
      position += 1;
      const id = newId();
      const stem = item.stemKey === null ? null : (stemText.get(item.stemKey) ?? null);
      const program = programInPrompt(item.prompt);
      const keyClass = keyClassFor(item.itemType, domain, program);
      const fp = fingerprintQuestion(printOf(stem, item.prompt), item.options.map((o) => o.text));
      await tx.insert(question).values({
        id,
        curriculumId: input.curriculumId,
        conceptIds: item.conceptIds,
        variantGroup: `pp-${fp.exact}`,
        difficulty: 3,
        answerType: answerTypeFor(item.itemType, program) satisfies AnswerType,
        prompt: item.prompt,
        options: item.options.length > 0 ? item.options : null,
        expectedAnswer: cleanPrinted(item.itemType, item.options, item.printedAnswer),
        isTransfer: false,
        source: "past_paper",
        verificationTier: "unverified",
        language: item.language,
        position,
        keyStatus: "unkeyed",
        keyRule: "unkeyed.no_evidence",
        keyUpdatedAt: now,
      });
      await tx.insert(pastQuestion).values({
        questionId: id,
        moduleId: paper.moduleId,
        sourceKind: "past_paper",
        itemType: item.itemType,
        keyClass,
        number: item.number,
        parentNumber: parentNumber(item.number),
        stemId: item.stemKey === null ? null : (stemIds.get(item.stemKey) ?? null),
        marks: item.marks,
        year: input.meta.year,
        session: input.meta.session,
        paperLabel: input.meta.label,
        fingerprint: fp.exact,
        simhash: fp.simhash,
        numberTokens: fp.numberTokens,
        needsDiagram: item.needsDiagram,
        diagramNote: item.diagramNote,
        needsTag: item.conceptIds.length === 0,
        createdAt: now,
        updatedAt: now,
      });
      await tx.insert(pastQuestionContribution).values({ id: newId(), questionId: id, userId: paper.userId, paperId: paper.id, uploadId: paper.uploadId, number: item.number, createdAt: now });
    }
    await tx
      .update(pastPaper)
      .set({
        year: input.meta.year,
        session: input.meta.session,
        semester: input.meta.semester,
        label: input.meta.label,
        status: "review",
        itemCount: input.items.length,
        noteCode: null,
        updatedAt: now,
      })
      .where(eq(pastPaper.id, paper.id));
    return true;
  });
}

// ---------- reading a paper ----------

export interface PaperItemRow {
  questionId: string;
  number: string;
  parentNumber: string | null;
  prompt: string;
  stem: string | null;
  itemType: PastItemType;
  keyClass: KeyClass;
  marks: number | null;
  options: { id: string; text: string }[];
  conceptIds: string[];
  needsTag: boolean;
  needsDiagram: boolean;
  diagramNote: string | null;
  /** Of the row itself, or of the earlier row it was merged into. */
  keyStatus: KeyStatus | null;
  /** The answer printed on the paper; only while the item is still a draft. */
  printedAnswer: string | null;
  confirmed: boolean;
  retired: boolean;
  /** Merged into an earlier copy of the same question when the paper was confirmed. */
  merged: boolean;
  /** The row to practise: the item itself, or the earlier row it was merged into. */
  practiceId: string;
  position: number;
}

/** The student's own items of one paper, in paper order (or of the whole module when `paperId` is null). */
export async function listPaperItems(db: Db, userId: string, scope: { paperId: string } | { moduleId: string }): Promise<(PaperItemRow & { paperId: string | null })[]> {
  const target = alias(question, "merge_target");
  const where =
    "paperId" in scope
      ? and(eq(pastQuestionContribution.paperId, scope.paperId), eq(pastQuestionContribution.userId, userId), isNull(pastQuestionContribution.withdrawnAt))
      : and(eq(pastQuestionContribution.userId, userId), eq(pastQuestion.moduleId, scope.moduleId), isNull(pastQuestionContribution.withdrawnAt),
        isNull(pastQuestion.scrubbedAt), isNull(retiredQuestion.questionId));
  const rows = await db
    .select({
      q: question,
      pq: pastQuestion,
      stem: questionStem.text,
      paperId: pastQuestionContribution.paperId,
      number: pastQuestionContribution.number,
      targetStatus: target.keyStatus,
      retiredId: retiredQuestion.questionId,
    })
    .from(pastQuestionContribution)
    .innerJoin(pastQuestion, eq(pastQuestion.questionId, pastQuestionContribution.questionId))
    .innerJoin(question, eq(question.id, pastQuestion.questionId))
    .leftJoin(questionStem, eq(questionStem.id, pastQuestion.stemId))
    .leftJoin(target, eq(target.id, pastQuestion.aliasOf))
    .leftJoin(retiredQuestion, eq(retiredQuestion.questionId, sql<string>`coalesce(${pastQuestion.aliasOf}, ${pastQuestion.questionId})`))
    .where(where)
    .orderBy(asc(question.position), asc(question.id));
  return rows.map((r) => ({
    paperId: r.paperId,
    questionId: r.q.id,
    number: r.number,
    parentNumber: parentNumber(r.number),
    prompt: r.q.prompt,
    stem: r.stem,
    itemType: r.pq.itemType,
    keyClass: r.pq.keyClass,
    marks: r.pq.marks,
    options: r.q.options ?? [],
    conceptIds: r.q.conceptIds,
    needsTag: r.pq.needsTag,
    needsDiagram: r.pq.needsDiagram,
    diagramNote: r.pq.diagramNote,
    keyStatus: r.pq.aliasOf !== null ? (r.targetStatus ?? null) : r.q.keyStatus,
    printedAnswer: r.pq.confirmedAt === null ? r.q.expectedAnswer : null,
    confirmed: r.pq.confirmedAt !== null,
    retired: r.retiredId !== null,
    merged: r.pq.aliasOf !== null,
    practiceId: r.pq.aliasOf ?? r.q.id,
    position: r.q.position,
  }));
}

/** The enrolled student's shared bank, with only question text and public paper metadata. */
export async function listSharedPaperItems(db: Db, userId: string, moduleId: string) {
  return db.select({
    practiceId: question.id, number: pastQuestion.number, prompt: question.prompt,
    year: pastQuestion.year, keyStatus: question.keyStatus,
    conceptIds: question.conceptIds, needsDiagram: pastQuestion.needsDiagram,
  }).from(pastQuestion)
    .innerJoin(question, eq(question.id, pastQuestion.questionId))
    .leftJoin(retiredQuestion, eq(retiredQuestion.questionId, question.id))
    .where(and(
      eq(pastQuestion.moduleId, moduleId), eq(pastQuestion.sourceKind, "past_paper"), eq(question.source, "past_paper"),
      isNotNull(pastQuestion.confirmedAt), isNull(pastQuestion.aliasOf), isNull(pastQuestion.scrubbedAt), isNull(retiredQuestion.questionId),
      sharedPastQuestion, enrolledInItemModule(userId),
    ))
    .orderBy(asc(question.position), asc(question.id));
}

// ---------- editing a draft (or an unshared confirmed item) ----------

export interface ItemPatch {
  number?: string;
  prompt?: string;
  itemType?: PastItemType;
  marks?: number | null;
  options?: { id: string; text: string }[];
  conceptIds?: string[];
  /** Draft items only. */
  printedAnswer?: string | null;
}

export type ItemEditError = "not_found" | "shared" | "invalid" | "duplicate_number" | "unknown_concept" | "answer_locked" | "not_a_draft";
export type ItemEditResult = { ok: true } | { ok: false; error: ItemEditError; detail?: string };

interface OwnRow {
  q: typeof question.$inferSelect;
  pq: typeof pastQuestion.$inferSelect;
  stem: string | null;
  paperId: string | null;
  contributionId: string;
  domain: string;
}

/** An item the student holds (an active contribution) that has not been scrubbed or merged away. */
async function ownRow(tx: Db, userId: string, questionId: string, includeAlias = false): Promise<OwnRow | null> {
  const [row] = await tx
    .select({ q: question, pq: pastQuestion, stem: questionStem.text, paperId: pastQuestionContribution.paperId, contributionId: pastQuestionContribution.id, domain: module.domain })
    .from(pastQuestion)
    .innerJoin(question, eq(question.id, pastQuestion.questionId))
    .innerJoin(
      pastQuestionContribution,
      and(eq(pastQuestionContribution.questionId, pastQuestion.questionId), eq(pastQuestionContribution.userId, userId), isNull(pastQuestionContribution.withdrawnAt)),
    )
    .innerJoin(module, eq(module.id, pastQuestion.moduleId))
    .leftJoin(questionStem, eq(questionStem.id, pastQuestion.stemId))
    .where(and(eq(pastQuestion.questionId, questionId), isNull(pastQuestion.scrubbedAt), includeAlias ? undefined : isNull(pastQuestion.aliasOf)));
  return row ?? null;
}

/** Another student holds the item, it was shared, or a reviewer pinned it: the owner may no longer change it. */
async function heldByOthers(tx: Db, userId: string, row: OwnRow): Promise<boolean> {
  if (row.pq.pinnedShared) {
    const [pinned] = await tx.select({ id: pastQuestion.questionId }).from(pastQuestion)
      .where(and(eq(pastQuestion.questionId, row.q.id), pinnedPastQuestion));
    if (pinned !== undefined) return true;
  }
  const [other] = await tx
    .select({ id: pastQuestionContribution.id })
    .from(pastQuestionContribution)
    .where(
      and(
        sql`${pastQuestionContribution.questionId} in ${questionFamily(row.q.id)}`,
        isNull(pastQuestionContribution.withdrawnAt),
        or(ne(pastQuestionContribution.userId, userId), isNotNull(pastQuestionContribution.sharedAt)),
      ),
    )
    .limit(1);
  return other !== undefined;
}

async function paperNumbers(tx: Db, userId: string, paperId: string | null, exceptQuestionIds: readonly string[]): Promise<Set<string>> {
  if (paperId === null) return new Set();
  const rows = await tx
    .select({ number: pastQuestionContribution.number, questionId: pastQuestionContribution.questionId })
    .from(pastQuestionContribution)
    .where(and(eq(pastQuestionContribution.paperId, paperId), eq(pastQuestionContribution.userId, userId), isNull(pastQuestionContribution.withdrawnAt)));
  return new Set(rows.filter((r) => !exceptQuestionIds.includes(r.questionId)).map((r) => r.number));
}

async function moduleConceptIds(tx: Db, moduleId: string): Promise<Set<string>> {
  const rows = await tx.select({ id: moduleConcept.conceptId }).from(moduleConcept).where(eq(moduleConcept.moduleId, moduleId));
  return new Set(rows.map((r) => r.id));
}

/** The print of an item's text, its derived fields, and the key class it belongs to. */
function derive(domain: string, itemType: PastItemType, stem: string | null, prompt: string, options: readonly { id: string; text: string }[]) {
  const program = programInPrompt(prompt);
  const fp = fingerprintQuestion(printOf(stem, prompt), options.map((o) => o.text));
  return { keyClass: keyClassFor(itemType, domain, program), answerType: answerTypeFor(itemType, program), fp };
}

/** `printed` for a multiple-choice item must be an option id; anything else is dropped. */
function cleanPrinted(itemType: PastItemType, options: readonly { id: string }[], raw: string | null): string | null {
  if (raw === null) return null;
  const text = raw.trim();
  if (text === "") return null;
  if (itemType === "mcq") {
    const id = text.toLowerCase().replace(/[().\s]/g, "");
    return options.some((o) => o.id === id) ? id : null;
  }
  return text.slice(0, PRINTED_ANSWER_MAX_CHARS);
}

/** Consent and confirmation can change the row we are about to edit. Lock before reading its current state. */
async function lockPaperItemsTx(tx: Db, ids: string[]) {
  const rows = await tx.select({ id: pastQuestion.questionId, moduleId: pastQuestion.moduleId }).from(pastQuestion)
    .where(inArray(pastQuestion.questionId, ids));
  await lockModuleRowsTx(tx, rows.map(({ moduleId }) => moduleId));
  await lockKeyQuestionRowsTx(tx, rows.map(({ id }) => id));
  return rows;
}

export async function editPaperItem(db: Db, userId: string, questionId: string, patch: ItemPatch, now: Date): Promise<ItemEditResult> {
  return db.transaction(async (tx): Promise<ItemEditResult> => {
    await lockPaperItemsTx(tx, [questionId]);
    const row = await ownRow(tx, userId, questionId);
    if (row === null) return { ok: false, error: "not_found" };
    const confirmed = row.pq.confirmedAt !== null;
    if (confirmed && (await heldByOthers(tx, userId, row))) return { ok: false, error: "shared" };
    if (confirmed && patch.printedAnswer !== undefined) return { ok: false, error: "answer_locked" };

    const itemType = patch.itemType ?? row.pq.itemType;
    const checked = checkItemFields({
      itemType,
      prompt: patch.prompt ?? row.q.prompt,
      marks: patch.marks === undefined ? row.pq.marks : patch.marks,
      options: patch.options ?? row.q.options ?? [],
    });
    if (!checked.ok) return { ok: false, error: "invalid", detail: checked.error };

    let number = row.pq.number;
    if (patch.number !== undefined && patch.number !== number) {
      number = patch.number;
      if ((await paperNumbers(tx, userId, row.paperId, [questionId])).has(number)) return { ok: false, error: "duplicate_number" };
    }
    let conceptIds = row.q.conceptIds;
    if (patch.conceptIds !== undefined) {
      const known = await moduleConceptIds(tx, row.pq.moduleId);
      if (patch.conceptIds.some((c) => !known.has(c))) return { ok: false, error: "unknown_concept" };
      conceptIds = [...new Set(patch.conceptIds)];
    }
    const printed = confirmed ? null : patch.printedAnswer !== undefined ? cleanPrinted(itemType, checked.options, patch.printedAnswer) : cleanPrinted(itemType, checked.options, row.q.expectedAnswer);
    const d = derive(row.domain, itemType, row.stem, checked.prompt, checked.options);

    await tx
      .update(question)
      .set({
        prompt: checked.prompt,
        options: checked.options.length > 0 ? checked.options : null,
        answerType: d.answerType,
        conceptIds,
        variantGroup: `pp-${d.fp.exact}`,
        ...(confirmed ? {} : { expectedAnswer: printed }),
      })
      .where(eq(question.id, questionId));
    await tx
      .update(pastQuestion)
      .set({
        number,
        parentNumber: parentNumber(number),
        itemType,
        keyClass: d.keyClass,
        marks: checked.marks,
        fingerprint: d.fp.exact,
        simhash: d.fp.simhash,
        numberTokens: d.fp.numberTokens,
        needsTag: conceptIds.length === 0,
        updatedAt: now,
      })
      .where(eq(pastQuestion.questionId, questionId));
    await tx
      .update(pastQuestionContribution)
      .set({ number })
      .where(and(eq(pastQuestionContribution.questionId, questionId), eq(pastQuestionContribution.userId, userId)));
    // A changed class changes which rules apply to evidence already recorded.
    if (confirmed && d.keyClass !== row.pq.keyClass) await recomputeKeyStatusTx(tx, questionId, now);
    return { ok: true };
  });
}

/** Cuts a draft item in two. The first keeps the options, the printed answer and the original row; the second is a short answer. */
export async function splitPaperItem(
  db: Db,
  userId: string,
  questionId: string,
  at: { numbers: [string, string]; prompts: [string, string] },
  now: Date,
): Promise<ItemEditResult> {
  return db.transaction(async (tx): Promise<ItemEditResult> => {
    await lockPaperItemsTx(tx, [questionId]);
    const row = await ownRow(tx, userId, questionId);
    if (row === null) return { ok: false, error: "not_found" };
    if (row.pq.confirmedAt !== null) return { ok: false, error: "not_a_draft" };
    const [n1, n2] = at.numbers;
    if (n1 === n2) return { ok: false, error: "duplicate_number" };
    const used = await paperNumbers(tx, userId, row.paperId, [questionId]);
    if (used.has(n1) || used.has(n2)) return { ok: false, error: "duplicate_number" };
    const first = checkItemFields({ itemType: row.pq.itemType, prompt: at.prompts[0], marks: row.pq.marks, options: row.q.options ?? [] });
    const secondType: PastItemType = row.pq.itemType === "mcq" ? "short_answer" : row.pq.itemType;
    const second = checkItemFields({ itemType: secondType, prompt: at.prompts[1], marks: null, options: [] });
    if (!first.ok) return { ok: false, error: "invalid", detail: first.error };
    if (!second.ok) return { ok: false, error: "invalid", detail: second.error };

    const d1 = derive(row.domain, row.pq.itemType, row.stem, first.prompt, first.options);
    const d2 = derive(row.domain, secondType, row.stem, second.prompt, second.options);
    await tx.update(question).set({ prompt: first.prompt, answerType: d1.answerType, variantGroup: `pp-${d1.fp.exact}` }).where(eq(question.id, questionId));
    await tx
      .update(pastQuestion)
      .set({ number: n1, parentNumber: parentNumber(n1), keyClass: d1.keyClass, fingerprint: d1.fp.exact, simhash: d1.fp.simhash, numberTokens: d1.fp.numberTokens, updatedAt: now })
      .where(eq(pastQuestion.questionId, questionId));
    await tx.update(pastQuestionContribution).set({ number: n1 }).where(and(eq(pastQuestionContribution.questionId, questionId), eq(pastQuestionContribution.userId, userId)));

    // Make room right after the original, so the paper keeps its order.
    await tx
      .update(question)
      .set({ position: sql`${question.position} + 1` })
      .where(and(eq(question.curriculumId, row.q.curriculumId), sql`${question.position} > ${row.q.position}`));
    const id = newId();
    await tx.insert(question).values({
      id,
      curriculumId: row.q.curriculumId,
      conceptIds: row.q.conceptIds,
      variantGroup: `pp-${d2.fp.exact}`,
      difficulty: row.q.difficulty,
      answerType: d2.answerType,
      prompt: second.prompt,
      options: null,
      expectedAnswer: null,
      isTransfer: false,
      source: row.q.source,
      verificationTier: "unverified",
      language: row.q.language,
      position: row.q.position + 1,
      keyStatus: "unkeyed",
      keyRule: "unkeyed.no_evidence",
      keyUpdatedAt: now,
    });
    await tx.insert(pastQuestion).values({
      questionId: id,
      moduleId: row.pq.moduleId,
      sourceKind: row.pq.sourceKind,
      itemType: secondType,
      keyClass: d2.keyClass,
      number: n2,
      parentNumber: parentNumber(n2),
      stemId: row.pq.stemId,
      marks: null,
      year: row.pq.year,
      session: row.pq.session,
      paperLabel: row.pq.paperLabel,
      fingerprint: d2.fp.exact,
      simhash: d2.fp.simhash,
      numberTokens: d2.fp.numberTokens,
      needsDiagram: row.pq.needsDiagram,
      diagramNote: row.pq.diagramNote,
      needsTag: row.q.conceptIds.length === 0,
      createdAt: now,
      updatedAt: now,
    });
    await tx.insert(pastQuestionContribution).values({ id: newId(), questionId: id, userId, paperId: row.paperId, uploadId: null, number: n2, createdAt: now });
    if (row.paperId !== null) {
      const [paper] = await tx.select({ uploadId: pastPaper.uploadId }).from(pastPaper).where(eq(pastPaper.id, row.paperId));
      await tx.update(pastQuestionContribution).set({ uploadId: paper?.uploadId ?? null }).where(eq(pastQuestionContribution.questionId, id));
      await tx.update(pastPaper).set({ itemCount: sql`${pastPaper.itemCount} + 1`, updatedAt: now }).where(eq(pastPaper.id, row.paperId));
    }
    return { ok: true };
  });
}

/** Joins two draft items of the same paper into the earlier one (prompts one after the other, marks added). */
export async function mergePaperItems(db: Db, userId: string, ids: [string, string], now: Date): Promise<ItemEditResult> {
  return db.transaction(async (tx): Promise<ItemEditResult> => {
    await lockPaperItemsTx(tx, ids);
    const a = await ownRow(tx, userId, ids[0]);
    const b = await ownRow(tx, userId, ids[1]);
    if (a === null || b === null || ids[0] === ids[1]) return { ok: false, error: "not_found" };
    if (a.pq.confirmedAt !== null || b.pq.confirmedAt !== null) return { ok: false, error: "not_a_draft" };
    if (a.paperId === null || a.paperId !== b.paperId) return { ok: false, error: "invalid", detail: "different_papers" };
    const [keep, drop] = a.q.position <= b.q.position ? [a, b] : [b, a];
    const marks = keep.pq.marks !== null && drop.pq.marks !== null ? keep.pq.marks + drop.pq.marks : (keep.pq.marks ?? drop.pq.marks);
    const options = (keep.q.options ?? []).length > 0 ? (keep.q.options ?? []) : (drop.q.options ?? []);
    const checked = checkItemFields({ itemType: keep.pq.itemType, prompt: `${keep.q.prompt}\n\n${drop.q.prompt}`, marks, options });
    if (!checked.ok) return { ok: false, error: "invalid", detail: checked.error };
    const conceptIds = [...new Set([...keep.q.conceptIds, ...drop.q.conceptIds])];
    const printed = cleanPrinted(keep.pq.itemType, checked.options, keep.q.expectedAnswer ?? drop.q.expectedAnswer);
    const d = derive(keep.domain, keep.pq.itemType, keep.stem, checked.prompt, checked.options);
    await tx
      .update(question)
      .set({ prompt: checked.prompt, options: checked.options.length > 0 ? checked.options : null, conceptIds, answerType: d.answerType, variantGroup: `pp-${d.fp.exact}`, expectedAnswer: printed })
      .where(eq(question.id, keep.q.id));
    await tx
      .update(pastQuestion)
      .set({ marks: checked.marks, keyClass: d.keyClass, fingerprint: d.fp.exact, simhash: d.fp.simhash, numberTokens: d.fp.numberTokens, needsTag: conceptIds.length === 0, updatedAt: now })
      .where(eq(pastQuestion.questionId, keep.q.id));
    await tx.delete(question).where(eq(question.id, drop.q.id));
    await tx.update(pastPaper).set({ itemCount: sql`greatest(${pastPaper.itemCount} - 1, 0)`, updatedAt: now }).where(eq(pastPaper.id, a.paperId));
    return { ok: true };
  });
}

/** Stems that no item uses any more go with the items. */
async function dropUnusedStems(tx: Db, moduleId: string): Promise<void> {
  await tx.delete(questionStem).where(and(eq(questionStem.moduleId, moduleId), sql`not exists (select 1 from ${pastQuestion} where ${pastQuestion.stemId} = ${questionStem.id})`));
}

/** Whether anyone still holds an item: an active contribution on it or on a row merged into it, a share, or a pin. */
async function isHeld(tx: Db, questionId: string): Promise<boolean> {
  const [row] = await tx.select({ id: pastQuestion.questionId }).from(pastQuestion)
    .where(and(eq(pastQuestion.questionId, questionId), or(pinnedPastQuestion, activeQuestionClaim(questionId))));
  return row !== undefined;
}

/**
 * D-21: the last holder is gone. The item's text, options, answer and evidence are removed and it is retired, so
 * nothing extracted from a deleted file stays behind. The row itself stays (attempts reference it).
 */
async function scrubQuestion(tx: Db, questionId: string, now: Date): Promise<void> {
  const [pq] = await tx.select({ moduleId: pastQuestion.moduleId }).from(pastQuestion).where(eq(pastQuestion.questionId, questionId));
  if (pq === undefined) return;
  await tx
    .update(question)
    .set({
      prompt: "",
      options: null,
      expectedAnswer: null,
      rubric: null,
      keyMarking: null,
      authoredHints: null,
      params: null,
      codeFiles: null,
      codeInput: null,
      grading: null,
      variantGroup: `pp-scrubbed-${questionId}`,
      keyStatus: "unkeyed",
      keyRule: "unkeyed.no_evidence",
      keyVersion: sql`${question.keyVersion} + 1`,
      keyUpdatedAt: now,
    })
    .where(eq(question.id, questionId));
  await tx
    .update(pastQuestion)
    .set({
      scrubbedAt: now, stemId: null, diagramNote: null, diagramPage: null, paperLabel: null, session: null, year: null,
      fingerprint: `scrubbed:${questionId}`, simhash: "0000000000000000", numberTokens: "", updatedAt: now,
    })
    .where(eq(pastQuestion.questionId, questionId));
  await tx.delete(questionKeyEvidence).where(eq(questionKeyEvidence.questionId, questionId));
  await tx.insert(retiredQuestion).values({ questionId, retiredBy: "system:source_deleted", retiredAt: now }).onConflictDoNothing();
  await clearAgentRunOutput(tx, [`question:${questionId}`]);
  await dropUnusedStems(tx, pq.moduleId);
}

/** Include retained aliases with no source link. Their attempt and report rows still reference the scrubbed ID. */
async function scrubUnheldItems(tx: Db, touched: string[], now: Date): Promise<number> {
  if (touched.length === 0) return 0;
  const rows = await tx.select({ id: pastQuestion.questionId, parent: pastQuestion.aliasOf }).from(pastQuestion)
    .where(inArray(pastQuestion.questionId, touched));
  const roots = [...new Set(rows.map(({ id, parent }) => parent ?? id))];
  if (roots.length === 0) return 0;
  const orphaned = await tx.select({ id: pastQuestion.questionId }).from(pastQuestion)
    .where(and(inArray(pastQuestion.aliasOf, roots), isNull(pastQuestion.scrubbedAt),
      sql`not exists (select 1 from ${pastQuestionContribution}
        where ${pastQuestionContribution.questionId} = ${pastQuestion.questionId}
          and ${pastQuestionContribution.uploadId} is not null)`));
  const candidates = [...new Set([...touched, ...roots, ...orphaned.map(({ id }) => id)])];
  await lockKeyQuestionRowsTx(tx, candidates);
  let count = 0;
  for (const id of candidates) {
    const [state] = await tx.select({ scrubbedAt: pastQuestion.scrubbedAt }).from(pastQuestion).where(eq(pastQuestion.questionId, id));
    if (state === undefined || state.scrubbedAt !== null || await isHeld(tx, id)) continue;
    await scrubQuestion(tx, id, now);
    count += 1;
  }
  return count;
}

/**
 * The student removes an item. A draft goes entirely. A confirmed item loses their contribution and is scrubbed and
 * retired when nobody else holds it.
 */
export async function deletePaperItem(db: Db, userId: string, questionId: string, now: Date): Promise<ItemEditResult> {
  return db.transaction(async (tx): Promise<ItemEditResult> => {
    const before = await ownRow(tx, userId, questionId, true);
    if (before === null) return { ok: false, error: "not_found" };
    await lockModuleRowsTx(tx, [before.pq.moduleId]);
    await lockKeyQuestionRowsTx(tx, [questionId]);
    const row = await ownRow(tx, userId, questionId, true);
    if (row === null) return { ok: false, error: "not_found" };
    if (row.pq.confirmedAt === null) {
      await tx.delete(question).where(eq(question.id, questionId));
      await dropUnusedStems(tx, row.pq.moduleId);
    } else {
      await tx
        .update(pastQuestionContribution)
        .set({ withdrawnAt: now })
        .where(eq(pastQuestionContribution.id, row.contributionId));
      const root = row.pq.aliasOf ?? questionId;
      const paper = row.paperId === null ? null : await getPaperForUser(tx, userId, row.paperId);
      if (paper !== null) {
        const [other] = await tx.select({ id: pastQuestionContribution.id }).from(pastQuestionContribution)
          .where(and(eq(pastQuestionContribution.paperId, paper.id), isNull(pastQuestionContribution.withdrawnAt),
            sql`${pastQuestionContribution.questionId} in ${questionFamily(root)}`)).limit(1);
        if (other === undefined) {
          const evidence = await ownPaperEvidence(tx, root, paper);
          await withdrawKeyEvidence(tx, { evidenceIds: evidence.map(({ id }) => id) }, now);
        }
      }
      await scrubUnheldItems(tx, [questionId], now);
    }
    if (row.paperId !== null) await tx.update(pastPaper).set({ itemCount: sql`greatest(${pastPaper.itemCount} - 1, 0)`, updatedAt: now }).where(eq(pastPaper.id, row.paperId));
    return { ok: true };
  });
}

// ---------- confirming ----------

export type ConfirmResult =
  | { ok: true; confirmed: number; merged: number }
  | { ok: false; error: "not_found" | "not_in_review" | "empty" | "needs_tag"; count?: number };

/**
 * The student confirms the extraction. Private duplicates can alias an earlier private item from the same student
 * (D-21), while consenting papers enter the shared pool in this transaction. A printed answer becomes `mark_scheme` evidence.
 */
export async function confirmPaper(db: Db, userId: string, paperId: string, now: Date): Promise<ConfirmResult> {
  return db.transaction(async (tx): Promise<ConfirmResult> => {
    const owned = and(eq(pastPaper.id, paperId), eq(pastPaper.userId, userId));
    const [before] = await tx.select({ moduleId: pastPaper.moduleId }).from(pastPaper).where(owned);
    if (before === undefined) return { ok: false, error: "not_found" };
    await lockModuleRowsTx(tx, [before.moduleId]);
    const [paper] = await tx.select().from(pastPaper).where(and(owned, eq(pastPaper.moduleId, before.moduleId))).for("update");
    if (paper === undefined) return { ok: false, error: "not_found" };
    if (paper.status !== "review") return { ok: false, error: "not_in_review" };

    const drafts = await tx
      .select({ q: question, pq: pastQuestion })
      .from(pastQuestionContribution)
      .innerJoin(pastQuestion, eq(pastQuestion.questionId, pastQuestionContribution.questionId))
      .innerJoin(question, eq(question.id, pastQuestion.questionId))
      .where(and(eq(pastQuestionContribution.paperId, paperId), eq(pastQuestionContribution.userId, userId), isNull(pastQuestionContribution.withdrawnAt), isNull(pastQuestion.confirmedAt)))
      .orderBy(asc(question.position), asc(question.id));
    if (drafts.length === 0) return { ok: false, error: "empty" };
    const untagged = drafts.filter((d) => d.pq.needsTag || d.q.conceptIds.length === 0).length;
    if (untagged > 0) return { ok: false, error: "needs_tag", count: untagged };

    // The student's own earlier confirmed items in this module.
    const earlier = paper.shareRequested ? [] : await tx
      .select({ q: question, pq: pastQuestion })
      .from(pastQuestion)
      .innerJoin(question, eq(question.id, pastQuestion.questionId))
      .leftJoin(retiredQuestion, eq(retiredQuestion.questionId, question.id))
      .where(and(
        eq(pastQuestion.moduleId, paper.moduleId), eq(pastQuestion.sourceKind, "past_paper"), isNotNull(pastQuestion.confirmedAt),
        isNull(pastQuestion.scrubbedAt), isNull(pastQuestion.aliasOf), isNull(retiredQuestion.questionId), sql`not (${sharedPastQuestion})`,
        activeQuestionClaim(sql`${pastQuestion.questionId}`, userId),
      ))
      .orderBy(asc(pastQuestion.confirmedAt), asc(question.id));
    await lockKeyQuestionRowsTx(tx, [...drafts, ...earlier].map(({ q }) => q.id));

    let merged = 0;
    for (const d of drafts) {
      const print = { exact: d.pq.fingerprint, simhash: d.pq.simhash, numberTokens: d.pq.numberTokens, itemType: d.pq.itemType };
      const survivor = earlier.find((e) => compatibleKeys(d, e) &&
        sameQuestion(print, { exact: e.pq.fingerprint, simhash: e.pq.simhash, numberTokens: e.pq.numberTokens, itemType: e.pq.itemType }));
      const printed = cleanPrinted(d.pq.itemType, d.q.options ?? [], d.q.expectedAnswer);
      const target = survivor?.q.id ?? d.q.id;
      if (survivor !== undefined) {
        merged += 1;
        await tx.update(pastQuestion).set({ aliasOf: target, confirmedAt: now, updatedAt: now }).where(eq(pastQuestion.questionId, d.q.id));
      } else {
        await tx.update(pastQuestion).set({ confirmedAt: now, updatedAt: now }).where(eq(pastQuestion.questionId, d.q.id));
      }
      // The draft held the printed answer in the key column; from here the key comes from evidence only.
      await tx.update(question).set({ expectedAnswer: null }).where(eq(question.id, d.q.id));
      const key = printed === null ? null : printedAnswerToKey(d.pq.keyClass, printed, d.pq.marks);
      if (key !== null) {
        const [existing] = await tx
          .select({ id: questionKeyEvidence.id })
          .from(questionKeyEvidence)
          .where(and(eq(questionKeyEvidence.questionId, target), eq(questionKeyEvidence.source, "mark_scheme"), isNull(questionKeyEvidence.withdrawnAt)))
          .limit(1);
        // A private alias keeps its own printed answer, ready if the two papers later make different sharing choices.
        const evidenceTarget = existing === undefined ? target : d.q.id;
        await addKeyEvidenceTx(tx, { questionId: evidenceTarget, source: "mark_scheme", verdict: "proposes", value: key, uploadId: paper.uploadId }, now);
      }
    }
    await tx.update(pastPaper).set({ status: "confirmed", confirmedAt: now, itemCount: drafts.length, updatedAt: now }).where(eq(pastPaper.id, paperId));
    const [source] = paper.shareRequested ? await tx.select({ id: materialUpload.id }).from(materialUpload).where(and(
      eq(materialUpload.id, paper.uploadId), eq(materialUpload.userId, userId),
      eq(materialUpload.moduleId, paper.moduleId), eq(materialUpload.kind, "past_paper"),
    )) : [];
    if (source !== undefined) {
      const change = await applyPaperSharingTx(tx, paper, true, now);
      merged += change.merged;
    }
    return { ok: true, confirmed: drafts.length, merged };
  });
}

// ---------- consent on confirmed paper claims ----------

type QuestionRows = { q: typeof question.$inferSelect; pq: typeof pastQuestion.$inferSelect };
type KeyEvidence = typeof questionKeyEvidence.$inferSelect;

/** Matches weighted open keys and preserves option IDs even when fingerprints sort the option text. */
function compatibleKeys(a: QuestionRows, b: QuestionRows): boolean {
  if (a.pq.itemType !== b.pq.itemType || a.pq.keyClass !== b.pq.keyClass || a.q.answerType !== b.q.answerType ||
    (a.pq.keyClass === "open" && a.pq.marks !== b.pq.marks) ||
    (a.pq.itemType === "code" && a.q.language !== b.q.language)) return false;
  const options = a.q.options ?? [];
  const other = new Map((b.q.options ?? []).map(({ id, text }) => [id, text]));
  return options.length === other.size && options.every(({ id, text }) => other.get(id) === text);
}

function paperClaims(tx: Db, paper: PaperRow, claimId?: string) {
  return tx.select({ c: pastQuestionContribution, q: question, pq: pastQuestion, stem: questionStem.text })
    .from(pastQuestionContribution)
    .innerJoin(pastQuestion, eq(pastQuestion.questionId, pastQuestionContribution.questionId))
    .innerJoin(question, eq(question.id, pastQuestion.questionId))
    .leftJoin(questionStem, eq(questionStem.id, pastQuestion.stemId))
    .where(and(
      eq(pastQuestionContribution.userId, paper.userId), eq(pastQuestionContribution.paperId, paper.id),
      eq(pastQuestionContribution.uploadId, paper.uploadId), isNull(pastQuestionContribution.withdrawnAt),
      eq(pastQuestion.moduleId, paper.moduleId), eq(pastQuestion.sourceKind, "past_paper"), eq(question.source, "past_paper"),
      isNotNull(pastQuestion.confirmedAt), isNull(pastQuestion.scrubbedAt),
      claimId === undefined ? undefined : eq(pastQuestionContribution.id, claimId),
    ))
    .orderBy(asc(question.position), asc(question.id));
}

async function transferEvidence(tx: Db, target: string, rows: KeyEvidence[], now: Date, merged = false): Promise<void> {
  const moved = rows.filter((row) => row.questionId !== target);
  if (moved.length === 0) return;
  const [q] = await tx.select({ version: question.keyVersion }).from(question).where(eq(question.id, target));
  if (q === undefined) throw new Error("evidence target not found");
  await tx.insert(questionKeyEvidence).values(moved.map((row) => ({
    ...row, id: newId(), questionId: target, keyVersion: q.version,
    note: merged ? "merged" : row.note,
  })));
  await tx.update(questionKeyEvidence).set({ withdrawnAt: now })
    .where(inArray(questionKeyEvidence.id, moved.map(({ id }) => id)));
}

/** For a paper, evidence may come from its own upload or its owner's explicitly linked mark schemes. */
async function ownPaperEvidence(tx: Db, questionId: string, paper: Pick<PaperRow, "id" | "userId" | "uploadId">): Promise<KeyEvidence[]> {
  return tx.select().from(questionKeyEvidence).where(and(
    eq(questionKeyEvidence.questionId, questionId), isNull(questionKeyEvidence.withdrawnAt),
    or(
      eq(questionKeyEvidence.uploadId, paper.uploadId),
      sql`${questionKeyEvidence.uploadId} in (
        select ${markSchemeLink.uploadId} from ${markSchemeLink}
        inner join ${materialUpload} on ${materialUpload.id} = ${markSchemeLink.uploadId}
        where ${markSchemeLink.paperId} = ${paper.id} and ${markSchemeLink.userId} = ${paper.userId}
        and ${materialUpload.userId} = ${paper.userId} and ${materialUpload.kind} = 'mark_scheme'
      )`,
    ),
  ));
}

async function separatePrivateAlias(tx: Db, id: string, previous: string, paper: Pick<PaperRow, "id" | "userId" | "uploadId">, now: Date) {
  await lockKeyQuestionRowsTx(tx, [previous, id]);
  await transferEvidence(tx, id, await ownPaperEvidence(tx, previous, paper), now);
  await tx.update(pastQuestion).set({ aliasOf: null, updatedAt: now }).where(eq(pastQuestion.questionId, id));
  if (await isHeld(tx, previous)) await recomputeKeyStatusTx(tx, previous, now, { clearMissingKey: true });
  else await scrubQuestion(tx, previous, now);
  await recomputeKeyStatusTx(tx, id, now, { clearMissingKey: true });
}

async function prepareForSharing(tx: Db, row: QuestionRows, paper: PaperRow, now: Date) {
  const id = row.q.id;
  if (row.pq.aliasOf !== null) {
    await separatePrivateAlias(tx, id, row.pq.aliasOf, paper, now);
  } else {
    // Private duplicates may have supplied their paper's evidence to this row while it was private.
    const privateAliases = await tx.select({ id: pastQuestion.questionId, paper: pastPaper }).from(pastQuestion)
      .innerJoin(pastQuestionContribution, eq(pastQuestionContribution.questionId, pastQuestion.questionId))
      .innerJoin(pastPaper, eq(pastPaper.id, pastQuestionContribution.paperId))
      .where(and(eq(pastQuestion.aliasOf, id), isNull(pastQuestionContribution.withdrawnAt), isNull(pastQuestionContribution.sharedAt)));
    await lockKeyQuestionRowsTx(tx, [id, ...privateAliases.map((alias) => alias.id)]);
    for (const alias of privateAliases) await separatePrivateAlias(tx, alias.id, id, alias.paper, now);
  }
  // Earlier AI reviews could have used a student's private notes. Shared reviews use only the question and key.
  await tx.update(questionKeyEvidence).set({ withdrawnAt: now }).where(and(
    eq(questionKeyEvidence.questionId, id), eq(questionKeyEvidence.source, "ai_review"), isNull(questionKeyEvidence.withdrawnAt),
  ));
}

async function mergeSharedClaim(
  tx: Db, row: QuestionRows & { c: typeof pastQuestionContribution.$inferSelect }, target: string, now: Date,
): Promise<void> {
  const id = row.q.id;
  await lockKeyQuestionRowsTx(tx, [id, target]);
  // A stronger lock keeps new attempt/hint references from appearing between the history check and deletion.
  await tx.select({ id: question.id }).from(question).where(eq(question.id, id)).for("update");
  const [state] = await tx.select({
    sameUser: sql<boolean>`exists (select 1 from ${pastQuestionContribution} where ${pastQuestionContribution.questionId} = ${target}
      and ${pastQuestionContribution.userId} = ${row.c.userId})`,
    referenced: sql<boolean>`exists (select 1 from ${attempt} where ${attempt.questionId} = ${id})
      or exists (select 1 from ${hintEvent} where ${hintEvent.questionId} = ${id})
      or exists (select 1 from ${questionReport} where ${questionReport.questionId} = ${id})
      or exists (select 1 from ${questionFlag} where ${questionFlag.questionId} = ${id})
      or exists (select 1 from ${questionKeyEvidence} where ${questionKeyEvidence.questionId} = ${id}
        and ${questionKeyEvidence.source} = 'human')`,
  }).from(question).where(eq(question.id, id));
  const evidence = await tx.select().from(questionKeyEvidence)
    .where(and(eq(questionKeyEvidence.questionId, id), isNull(questionKeyEvidence.withdrawnAt)));
  await transferEvidence(tx, target, evidence, now, true);
  await tx.update(pastQuestion).set({ aliasOf: target, updatedAt: now }).where(eq(pastQuestion.aliasOf, id));
  if (state?.sameUser || state?.referenced) {
    await tx.update(pastQuestion).set({ aliasOf: target, updatedAt: now }).where(eq(pastQuestion.questionId, id));
  } else {
    await tx.update(pastQuestionContribution).set({ questionId: target }).where(eq(pastQuestionContribution.id, row.c.id));
    await clearAgentRunOutput(tx, [`question:${id}`]);
    await tx.delete(question).where(eq(question.id, id));
  }
  await touchSharedQuestion(tx, target, now);
  await recomputeKeyStatusTx(tx, target, now);
}

async function touchSharedQuestion(tx: Db, id: string, now: Date) {
  await tx.update(pastQuestion).set({
    updatedAt: sql`greatest(${now.toISOString()}::timestamptz, ${pastQuestion.updatedAt} + interval '1 millisecond')`,
  }).where(eq(pastQuestion.questionId, id));
}

async function withdrawSharedClaim(
  tx: Db, row: QuestionRows & { c: typeof pastQuestionContribution.$inferSelect }, paper: PaperRow, now: Date,
): Promise<boolean> {
  const id = row.pq.aliasOf ?? row.q.id;
  await lockKeyQuestionRowsTx(tx, [id, row.q.id]);
  await touchSharedQuestion(tx, id, now);
  const [held] = await tx.select({ id: pastQuestion.questionId }).from(pastQuestion)
    .where(and(eq(pastQuestion.questionId, id), or(pinnedPastQuestion, activeShare(paper.id))));
  if (held === undefined) {
    await tx.update(pastQuestionContribution).set({ sharedAt: null }).where(eq(pastQuestionContribution.id, row.c.id));
    await recomputeKeyStatusTx(tx, id, now);
    return false;
  }

  const copyId = newId();
  const [retired] = await tx.select().from(retiredQuestion)
    .where(inArray(retiredQuestion.questionId, [...new Set([id, row.q.id])]))
    .orderBy(asc(retiredQuestion.retiredAt)).limit(1);
  await tx.insert(question).values({
    ...row.q, id: copyId, expectedAnswer: null, rubric: null, keyMarking: null, keyStatus: "unkeyed",
    keyRule: "unkeyed.no_evidence", keyVersion: 0, keyUpdatedAt: now,
  });
  await tx.insert(pastQuestion).values({
    ...row.pq, questionId: copyId, aliasOf: null, pinnedShared: false, number: row.c.number,
    parentNumber: parentNumber(row.c.number), year: paper.year, session: paper.session, paperLabel: paper.label,
    createdAt: now, updatedAt: now,
  });
  if (retired !== undefined) await tx.insert(retiredQuestion).values({ ...retired, questionId: copyId });
  // Keep the old source link so deletion can scrub this alias even after the active claim moved.
  await tx.update(pastQuestionContribution).set({ withdrawnAt: now }).where(eq(pastQuestionContribution.id, row.c.id));
  await tx.insert(pastQuestionContribution).values({ ...row.c, id: newId(), questionId: copyId, sharedAt: null, withdrawnAt: null });
  await transferEvidence(tx, copyId, await ownPaperEvidence(tx, id, paper), now);
  await recomputeKeyStatusTx(tx, id, now, { clearMissingKey: true });
  await recomputeKeyStatusTx(tx, copyId, now);
  return true;
}

/** Callers hold the module lock. A claim belongs to a paper even when its question is now an alias. */
async function applyPaperSharingTx(tx: Db, paper: PaperRow, on: boolean, now: Date): Promise<PaperSharingChange> {
  const change = { merged: 0, split: 0 };
  const claims = (await paperClaims(tx, paper)).filter(({ c }) => (c.sharedAt !== null) !== on);
  if (!on && claims.length > 0) {
    await lockKeyQuestionRowsTx(tx, claims.map(({ q }) => q.id));
  }
  for (const claim of claims) {
    // An earlier claim in this paper can have detached or moved an alias.
    const [row] = await paperClaims(tx, paper, claim.c.id);
    if (row === undefined) continue;
    if (!on) {
      if (await withdrawSharedClaim(tx, row, paper, now)) change.split += 1;
      continue;
    }
    const [retired] = await tx.select({ id: retiredQuestion.questionId }).from(retiredQuestion)
      .where(eq(retiredQuestion.questionId, row.pq.aliasOf ?? row.q.id));
    if (retired !== undefined) continue;
    await prepareForSharing(tx, row, paper, now);
    const eligible = !row.pq.needsDiagram && !row.pq.needsTag && row.q.conceptIds.length > 0;
    const candidates = (!eligible ? [] : await tx.select({ q: question, pq: pastQuestion, stem: questionStem.text }).from(pastQuestion)
      .innerJoin(question, eq(question.id, pastQuestion.questionId))
      .leftJoin(questionStem, eq(questionStem.id, pastQuestion.stemId))
      .leftJoin(retiredQuestion, eq(retiredQuestion.questionId, question.id))
      .where(and(
        eq(pastQuestion.moduleId, paper.moduleId), eq(pastQuestion.fingerprint, row.pq.fingerprint),
        eq(pastQuestion.sourceKind, "past_paper"), eq(question.source, "past_paper"),
        isNotNull(pastQuestion.confirmedAt), isNull(pastQuestion.aliasOf), isNull(pastQuestion.scrubbedAt),
        eq(pastQuestion.needsDiagram, false), eq(pastQuestion.needsTag, false), sql`jsonb_array_length(${question.conceptIds}) > 0`,
        isNull(retiredQuestion.questionId), ne(question.id, row.q.id), sharedPastQuestion,
        sql`not exists (select 1 from ${pastQuestionContribution} where ${pastQuestionContribution.paperId} = ${paper.id}
          and ${pastQuestionContribution.questionId} in ${questionFamily(sql`${question.id}`)}
          and ${pastQuestionContribution.withdrawnAt} is null)`,
      ))
      .orderBy(asc(pastQuestion.confirmedAt), asc(question.id)));
    // The fingerprint normalizes punctuation. Keep punctuation significant for maths, code and option IDs.
    const comparableText = (text: string | null) => text?.replaceAll("\r\n", "\n").trim() ?? "";
    const target = candidates.find((candidate) => compatibleKeys(row, candidate) &&
      comparableText(candidate.q.prompt) === comparableText(row.q.prompt) && comparableText(candidate.stem) === comparableText(row.stem));
    await tx.update(pastQuestionContribution).set({ sharedAt: now }).where(eq(pastQuestionContribution.id, row.c.id));
    if (target === undefined) {
      await touchSharedQuestion(tx, row.q.id, now);
      await recomputeKeyStatusTx(tx, row.q.id, now, { clearMissingKey: true });
    } else {
      await mergeSharedClaim(tx, row, target.q.id, now);
      change.merged += 1;
    }
  }
  await dropUnusedStems(tx, paper.moduleId);
  return change;
}

// ---------- deleting an upload ----------

/**
 * Before a past-paper upload is deleted (D-21): drafts from it are removed, the student's claim on every confirmed
 * item from it is withdrawn, and items nobody else holds are scrubbed and retired. The file and its linked mark
 * schemes cease contributing evidence in the same transaction.
 */
export async function releaseUploadItems(db: Db, userId: string, uploadId: string, now: Date): Promise<{ removed: number; withdrawn: number; scrubbed: number }> {
  return db.transaction(async (tx) => {
    const targets = () => tx
      .select({
        id: pastQuestionContribution.id, questionId: pastQuestionContribution.questionId, moduleId: pastQuestion.moduleId,
        confirmedAt: pastQuestion.confirmedAt, withdrawnAt: pastQuestionContribution.withdrawnAt, aliasOf: pastQuestion.aliasOf,
      })
      .from(pastQuestionContribution)
      .innerJoin(pastQuestion, eq(pastQuestion.questionId, pastQuestionContribution.questionId))
      .where(and(eq(pastQuestionContribution.uploadId, uploadId), eq(pastQuestionContribution.userId, userId)));
    const [paper] = await tx.select({ id: pastPaper.id, moduleId: pastPaper.moduleId }).from(pastPaper)
      .where(and(eq(pastPaper.uploadId, uploadId), eq(pastPaper.userId, userId)));
    const moduleIds = new Set(paper === undefined ? (await targets()).map((row) => row.moduleId) : [paper.moduleId]);
    await lockModuleRowsTx(tx, [...moduleIds]);
    const rows = (await targets()).filter((row) => moduleIds.has(row.moduleId));
    await lockKeyQuestionRowsTx(tx, rows.map((row) => row.questionId));
    if (paper !== undefined) {
      const schemes = await tx.select({ id: markSchemeLink.uploadId }).from(markSchemeLink).where(eq(markSchemeLink.paperId, paper.id));
      for (const scheme of schemes) {
        await withdrawKeyEvidence(tx, { uploadId: scheme.id }, now);
        await clearExtractedUploadRunOutput(tx, scheme.id);
      }
    }
    if (rows.length > 0 || paper !== undefined) {
      await withdrawKeyEvidence(tx, { uploadId }, now);
      const questionIds = new Set(rows.flatMap(({ questionId, aliasOf }) => aliasOf === null ? [questionId] : [questionId, aliasOf]));
      await clearAgentRunOutput(tx, [`upload:${uploadId}`, `material:${uploadId}`, ...[...questionIds].map((id) => `question:${id}`)]);
    }
    const active = rows.filter((r) => r.withdrawnAt === null);
    const drafts = active.filter((r) => r.confirmedAt === null);
    const confirmed = active.filter((r) => r.confirmedAt !== null);
    if (drafts.length > 0) await tx.delete(question).where(inArray(question.id, drafts.map((r) => r.questionId)));
    if (confirmed.length > 0) {
      await tx
        .update(pastQuestionContribution)
        .set({ withdrawnAt: now })
        .where(inArray(pastQuestionContribution.id, confirmed.map((r) => r.id)));
    }
    const scrubbed = await scrubUnheldItems(tx, rows.filter((r) => r.confirmedAt !== null).map((r) => r.questionId), now);
    for (const moduleId of new Set(rows.map((r) => r.moduleId))) await dropUnusedStems(tx, moduleId);
    return { removed: drafts.length, withdrawn: confirmed.length, scrubbed };
  });
}

// ---------- reading for practice ----------

export interface PracticeItem {
  questionId: string;
  question: Question;
  moduleId: string;
  source: "past_paper" | "assignment";
  itemType: PastItemType;
  keyClass: KeyClass;
  keyStatus: KeyStatus | null;
  keyVersion: number;
  number: string;
  marks: number | null;
  needsDiagram: boolean;
  needsTag: boolean;
  diagramNote: string | null;
  paperLabel: string | null;
  year: number | null;
  /** The uploaded file of the student's own copy, for the diagram page link. */
  uploadId: string | null;
  /** The item's own prompt without the shared stem, and the stem. */
  ownPrompt: string;
  stem: string | null;
}

async function visibleExtractedRow(db: Db, userId: string, questionId: string, curriculumId?: string, allowShared = true) {
  const [row] = await db
    .select({ q: question, pq: pastQuestion, stem: questionStem.text })
    .from(pastQuestion)
    .innerJoin(question, eq(question.id, pastQuestion.questionId))
    .leftJoin(questionStem, eq(questionStem.id, pastQuestion.stemId))
    .where(and(eq(pastQuestion.questionId, questionId), inArray(question.source, [...EXTRACTED_SOURCES]), visibleTo(userId, allowShared),
      curriculumId === undefined ? undefined : eq(question.curriculumId, curriculumId)));
  return row ?? null;
}

/** The current extracted question for grading. Call with a transaction and lock=true immediately before recording an attempt. */
export async function getExtractedGradingQuestion(
  db: Db, userId: string, questionId: string, { lock = false, curriculumId }: { lock?: boolean; curriculumId?: string } = {},
) {
  let allowShared = true;
  if (lock) {
    const [item] = await lockPaperItemsTx(db, [questionId]);
    if (item === undefined) return null;
    const [enrolment] = await db.select({ id: moduleEnrolment.id }).from(moduleEnrolment)
      .where(and(eq(moduleEnrolment.moduleId, item.moduleId), eq(moduleEnrolment.userId, userId))).for("key share");
    allowShared = enrolment !== undefined;
  }
  const row = await visibleExtractedRow(db, userId, questionId, curriculumId, allowShared);
  return row === null ? null : {
    question: toCoreQuestion(row.q, { keyClass: row.pq.keyClass, stem: row.stem }),
    keyVersion: row.q.keyVersion,
    needsDiagram: row.pq.needsDiagram,
    needsTag: row.pq.needsTag,
  };
}

/** One confirmed item the student can see, in core shape. Null when they cannot see it. */
export async function getPracticeItem(db: Db, userId: string, questionId: string): Promise<PracticeItem | null> {
  const row = await visibleExtractedRow(db, userId, questionId);
  if (row === null) return null;
  const [mine] = await db
    .select({ uploadId: materialUpload.id, number: pastQuestionContribution.number, paperLabel: pastPaper.label, year: pastPaper.year })
    .from(pastQuestionContribution)
    .leftJoin(materialUpload, and(eq(materialUpload.id, pastQuestionContribution.uploadId), eq(materialUpload.userId, userId)))
    .leftJoin(pastPaper, and(eq(pastPaper.id, pastQuestionContribution.paperId), eq(pastPaper.userId, userId)))
    .where(and(sql`${pastQuestionContribution.questionId} in ${questionFamily(questionId)}`,
      eq(pastQuestionContribution.userId, userId), isNull(pastQuestionContribution.withdrawnAt)))
    .orderBy(asc(pastQuestionContribution.createdAt), asc(pastQuestionContribution.id))
    .limit(1);
  return {
    questionId,
    question: toCoreQuestion(row.q, { keyClass: row.pq.keyClass, stem: row.stem }),
    moduleId: row.pq.moduleId,
    source: row.pq.sourceKind === "assignment" ? "assignment" : "past_paper",
    itemType: row.pq.itemType,
    keyClass: row.pq.keyClass,
    keyStatus: row.q.keyStatus,
    keyVersion: row.q.keyVersion,
    number: mine?.number ?? row.pq.number,
    marks: row.pq.marks,
    needsDiagram: row.pq.needsDiagram,
    needsTag: row.pq.needsTag,
    diagramNote: mine?.uploadId != null ? row.pq.diagramNote : null,
    paperLabel: row.pq.sourceKind === "past_paper" ? mine?.paperLabel ?? null : row.pq.paperLabel,
    year: mine?.year ?? row.pq.year,
    uploadId: mine?.uploadId ?? null,
    ownPrompt: row.q.prompt,
    stem: row.stem,
  };
}

/** What the student last answered on the question, or null when they have not answered it. */
export async function latestAttemptResponse(db: Db, userId: string, questionId: string): Promise<string | null> {
  const [row] = await db
    .select({ response: attempt.response })
    .from(attempt)
    .where(and(eq(attempt.userId, userId), eq(attempt.questionId, questionId)))
    .orderBy(sql`${attempt.createdAt} desc`)
    .limit(1);
  return row?.response ?? null;
}

/** Calls of one agent role by one student since a time (a call that failed over counts once). */
export async function countRoleCallsSince(db: Db, userId: string, role: string, since: Date): Promise<number> {
  const [row] = await db
    .select({ n: sql<string>`count(distinct ${agentRun.traceId})` })
    .from(agentRun)
    .where(and(eq(agentRun.userId, userId), eq(agentRun.role, role), gte(agentRun.createdAt, since)));
  return Number(row?.n ?? 0);
}

/** Module concepts as a lookup for tagging and display. */
export async function listModuleConceptNames(db: Db, moduleId: string): Promise<{ id: string; name: string }[]> {
  return db
    .select({ id: concept.id, name: concept.name })
    .from(moduleConcept)
    .innerJoin(concept, eq(concept.id, moduleConcept.conceptId))
    .where(eq(moduleConcept.moduleId, moduleId))
    .orderBy(asc(concept.position));
}
