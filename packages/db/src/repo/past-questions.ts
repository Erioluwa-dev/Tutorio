import { and, asc, eq, inArray, isNotNull, isNull, ne, or, sql, type SQL } from "drizzle-orm";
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
import { agentRun, attempt, concept, course, materialUpload, module, moduleEnrolment, question, retiredQuestion } from "../schema";
import { moduleConcept } from "../schema/modules-map";
import { pastPaper, pastQuestion, pastQuestionContribution, questionKeyEvidence, questionStem } from "../schema/past-questions";
import { EXTRACTED_SOURCES, toCoreQuestion } from "./curriculum";
import { newId } from "./ids";
import { addKeyEvidence, lockKeyQuestionRowsTx, recomputeKeyStatusTx } from "./keys";
import { lockModuleRowsTx } from "./modules";

/**
 * Past-paper and assignment items (E-006 created this file with the visibility helpers; E-005 owns it for the paper
 * and item lifecycle).
 *
 * Who can see an extracted item (D-14, D-21, `12` section 5). It must be confirmed, not scrubbed and not an alias, and:
 * - the student holds an active contribution to it (their own paper or assignment), or to a row merged into it, or
 * - it is a past-paper item someone has shared (an active shared contribution, or a reviewer pinned a row that was
 *   shared) and the student is enrolled in its module. Assignment items are never shared.
 */
function visibleTo(userId: string): SQL {
  // The row itself, or any row that was merged into it (a student's later copy of the same question).
  const own = sql`exists (select 1 from ${pastQuestionContribution} where ${pastQuestionContribution.userId} = ${userId} and ${pastQuestionContribution.withdrawnAt} is null and (${pastQuestionContribution.questionId} = ${pastQuestion.questionId} or ${pastQuestionContribution.questionId} in (select pqa.question_id from past_question pqa where pqa.alias_of = ${pastQuestion.questionId})))`;
  const shared = sql`exists (select 1 from ${pastQuestionContribution} where ${pastQuestionContribution.questionId} = ${pastQuestion.questionId} and ${pastQuestionContribution.sharedAt} is not null and (${pastQuestionContribution.withdrawnAt} is null or ${pastQuestion.pinnedShared}))`;
  const enrolled = sql`exists (select 1 from ${moduleEnrolment} where ${moduleEnrolment.userId} = ${userId} and ${moduleEnrolment.moduleId} = ${pastQuestion.moduleId})`;
  const sharedVisible = and(eq(pastQuestion.sourceKind, "past_paper"), shared, enrolled);
  return and(isNotNull(pastQuestion.confirmedAt), isNull(pastQuestion.scrubbedAt), isNull(pastQuestion.aliasOf), or(own, sharedVisible)) as SQL;
}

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
    // Assignment items are practised only through their assignment page; never inject them into a generic module session.
    .where(and(eq(question.curriculumId, curriculumId), inArray(question.source, opts.includeAssignments === true ? [...EXTRACTED_SOURCES] : ["past_paper"]), visibleTo(userId)))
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
      : and(eq(pastQuestionContribution.userId, userId), eq(pastQuestion.moduleId, scope.moduleId), isNull(pastQuestionContribution.withdrawnAt), isNull(pastQuestion.scrubbedAt));
  const rows = await db
    .select({
      q: question,
      pq: pastQuestion,
      stem: questionStem.text,
      paperId: pastQuestionContribution.paperId,
      targetStatus: target.keyStatus,
    })
    .from(pastQuestionContribution)
    .innerJoin(pastQuestion, eq(pastQuestion.questionId, pastQuestionContribution.questionId))
    .innerJoin(question, eq(question.id, pastQuestion.questionId))
    .leftJoin(questionStem, eq(questionStem.id, pastQuestion.stemId))
    .leftJoin(target, eq(target.id, pastQuestion.aliasOf))
    .where(where)
    .orderBy(asc(question.position), asc(question.id));
  return rows.map((r) => ({
    paperId: r.paperId,
    questionId: r.q.id,
    number: r.pq.number,
    parentNumber: r.pq.parentNumber,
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
    merged: r.pq.aliasOf !== null,
    practiceId: r.pq.aliasOf ?? r.q.id,
    position: r.q.position,
  }));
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
  domain: string;
}

/** An item the student holds (an active contribution) that has not been scrubbed or merged away. */
async function ownRow(tx: Db, userId: string, questionId: string): Promise<OwnRow | null> {
  const [row] = await tx
    .select({ q: question, pq: pastQuestion, stem: questionStem.text, paperId: pastQuestionContribution.paperId, domain: module.domain })
    .from(pastQuestion)
    .innerJoin(question, eq(question.id, pastQuestion.questionId))
    .innerJoin(
      pastQuestionContribution,
      and(eq(pastQuestionContribution.questionId, pastQuestion.questionId), eq(pastQuestionContribution.userId, userId), isNull(pastQuestionContribution.withdrawnAt)),
    )
    .innerJoin(module, eq(module.id, pastQuestion.moduleId))
    .leftJoin(questionStem, eq(questionStem.id, pastQuestion.stemId))
    .where(and(eq(pastQuestion.questionId, questionId), isNull(pastQuestion.scrubbedAt), isNull(pastQuestion.aliasOf)));
  return row ?? null;
}

/** Another student holds the item, it was shared, or a reviewer pinned it: the owner may no longer change it. */
async function heldByOthers(tx: Db, userId: string, row: OwnRow): Promise<boolean> {
  if (row.pq.pinnedShared) return true;
  const [other] = await tx
    .select({ id: pastQuestionContribution.id })
    .from(pastQuestionContribution)
    .where(
      and(
        eq(pastQuestionContribution.questionId, row.q.id),
        or(and(ne(pastQuestionContribution.userId, userId), isNull(pastQuestionContribution.withdrawnAt)), isNotNull(pastQuestionContribution.sharedAt)),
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

export async function editPaperItem(db: Db, userId: string, questionId: string, patch: ItemPatch, now: Date): Promise<ItemEditResult> {
  return db.transaction(async (tx): Promise<ItemEditResult> => {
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
  const aliases = (await tx.select({ id: pastQuestion.questionId }).from(pastQuestion).where(eq(pastQuestion.aliasOf, questionId))).map((r) => r.id);
  const [active] = await tx
    .select({ id: pastQuestionContribution.id })
    .from(pastQuestionContribution)
    .where(and(inArray(pastQuestionContribution.questionId, [questionId, ...aliases]), isNull(pastQuestionContribution.withdrawnAt)))
    .limit(1);
  if (active !== undefined) return true;
  const [shared] = await tx
    .select({ id: pastQuestionContribution.id })
    .from(pastQuestionContribution)
    .where(and(eq(pastQuestionContribution.questionId, questionId), isNotNull(pastQuestionContribution.sharedAt)))
    .limit(1);
  if (shared !== undefined) return true;
  const [pq] = await tx.select({ pinned: pastQuestion.pinnedShared }).from(pastQuestion).where(eq(pastQuestion.questionId, questionId));
  return pq?.pinned === true;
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
      keyUpdatedAt: now,
    })
    .where(eq(question.id, questionId));
  await tx
    .update(pastQuestion)
    .set({ scrubbedAt: now, stemId: null, diagramNote: null, fingerprint: `scrubbed:${questionId}`, simhash: "0000000000000000", numberTokens: "", updatedAt: now })
    .where(eq(pastQuestion.questionId, questionId));
  await tx.delete(questionKeyEvidence).where(eq(questionKeyEvidence.questionId, questionId));
  await tx.insert(retiredQuestion).values({ questionId, retiredBy: "system:source_deleted", retiredAt: now }).onConflictDoNothing();
  await dropUnusedStems(tx, pq.moduleId);
}

/**
 * The student removes an item. A draft goes entirely. A confirmed item loses their contribution and is scrubbed and
 * retired when nobody else holds it.
 */
export async function deletePaperItem(db: Db, userId: string, questionId: string, now: Date): Promise<ItemEditResult> {
  return db.transaction(async (tx): Promise<ItemEditResult> => {
    const before = await ownRow(tx, userId, questionId);
    if (before === null) return { ok: false, error: "not_found" };
    await lockModuleRowsTx(tx, [before.pq.moduleId]);
    await lockKeyQuestionRowsTx(tx, [questionId]);
    const row = await ownRow(tx, userId, questionId);
    if (row === null) return { ok: false, error: "not_found" };
    if (row.pq.confirmedAt === null) {
      await tx.delete(question).where(eq(question.id, questionId));
      await dropUnusedStems(tx, row.pq.moduleId);
    } else {
      await tx
        .update(pastQuestionContribution)
        .set({ withdrawnAt: now })
        .where(and(eq(pastQuestionContribution.questionId, questionId), eq(pastQuestionContribution.userId, userId), isNull(pastQuestionContribution.withdrawnAt)));
      if (!(await isHeld(tx, questionId))) await scrubQuestion(tx, questionId, now);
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
 * The student confirms the extraction. Each draft becomes a confirmed item, unless the same student already has the
 * same question from an earlier paper (D-21: exact match, or a near match with the same numbers and type), in which
 * case it becomes a hidden alias of that earlier item. An answer printed on the paper becomes `mark_scheme` evidence.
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
    const earlier = await tx
      .select({ id: pastQuestion.questionId, itemType: pastQuestion.itemType, exact: pastQuestion.fingerprint, simhash: pastQuestion.simhash, numberTokens: pastQuestion.numberTokens })
      .from(pastQuestion)
      .innerJoin(
        pastQuestionContribution,
        and(eq(pastQuestionContribution.questionId, pastQuestion.questionId), eq(pastQuestionContribution.userId, userId), isNull(pastQuestionContribution.withdrawnAt)),
      )
      .where(and(eq(pastQuestion.moduleId, paper.moduleId), eq(pastQuestion.sourceKind, "past_paper"), isNotNull(pastQuestion.confirmedAt), isNull(pastQuestion.scrubbedAt), isNull(pastQuestion.aliasOf)));

    let merged = 0;
    for (const d of drafts) {
      const print = { exact: d.pq.fingerprint, simhash: d.pq.simhash, numberTokens: d.pq.numberTokens, itemType: d.pq.itemType };
      const survivor = earlier.find((e) => sameQuestion(print, { exact: e.exact, simhash: e.simhash, numberTokens: e.numberTokens, itemType: e.itemType }));
      const printed = cleanPrinted(d.pq.itemType, d.q.options ?? [], d.q.expectedAnswer);
      const target = survivor?.id ?? d.q.id;
      if (survivor !== undefined) {
        merged += 1;
        await tx.update(pastQuestion).set({ aliasOf: survivor.id, confirmedAt: now, updatedAt: now }).where(eq(pastQuestion.questionId, d.q.id));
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
        if (existing === undefined) await addKeyEvidence(tx, { questionId: target, source: "mark_scheme", verdict: "proposes", value: key, uploadId: paper.uploadId }, now);
      }
    }
    await tx.update(pastPaper).set({ status: "confirmed", confirmedAt: now, itemCount: drafts.length, updatedAt: now }).where(eq(pastPaper.id, paperId));
    return { ok: true, confirmed: drafts.length, merged };
  });
}

// ---------- deleting an upload ----------

/**
 * Before a past-paper upload is deleted (D-21): drafts from it are removed, the student's claim on every confirmed
 * item from it is withdrawn, and items nobody else holds are scrubbed and retired. Key evidence from the file is
 * withdrawn separately (`withdrawKeyEvidence({ uploadId })`).
 */
export async function releaseUploadItems(db: Db, userId: string, uploadId: string, now: Date): Promise<{ removed: number; withdrawn: number; scrubbed: number }> {
  return db.transaction(async (tx) => {
    const targets = () => tx
      .select({ id: pastQuestionContribution.id, questionId: pastQuestionContribution.questionId, moduleId: pastQuestion.moduleId, confirmedAt: pastQuestion.confirmedAt, aliasOf: pastQuestion.aliasOf })
      .from(pastQuestionContribution)
      .innerJoin(pastQuestion, eq(pastQuestion.questionId, pastQuestionContribution.questionId))
      .where(and(eq(pastQuestionContribution.uploadId, uploadId), eq(pastQuestionContribution.userId, userId), isNull(pastQuestionContribution.withdrawnAt)));
    const moduleIds = new Set((await targets()).map((row) => row.moduleId));
    await lockModuleRowsTx(tx, [...moduleIds]);
    const rows = (await targets()).filter((row) => moduleIds.has(row.moduleId));
    await lockKeyQuestionRowsTx(tx, rows.map((row) => row.questionId));
    const drafts = rows.filter((r) => r.confirmedAt === null);
    const confirmed = rows.filter((r) => r.confirmedAt !== null);
    if (drafts.length > 0) await tx.delete(question).where(inArray(question.id, drafts.map((r) => r.questionId)));
    if (confirmed.length > 0) {
      await tx
        .update(pastQuestionContribution)
        .set({ withdrawnAt: now })
        .where(inArray(pastQuestionContribution.id, confirmed.map((r) => r.id)));
    }
    let scrubbed = 0;
    // A merged-away row is judged first, then the earlier row it was merged into (it may have lost its last holder).
    const candidates = [...new Set([...confirmed.map((r) => r.questionId), ...confirmed.flatMap((r) => (r.aliasOf === null ? [] : [r.aliasOf]))])];
    for (const id of candidates) {
      if (!(await isHeld(tx, id))) {
        const [state] = await tx.select({ scrubbedAt: pastQuestion.scrubbedAt }).from(pastQuestion).where(eq(pastQuestion.questionId, id));
        if (state?.scrubbedAt != null) continue;
        await scrubQuestion(tx, id, now);
        scrubbed += 1;
      }
    }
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
  number: string;
  marks: number | null;
  needsDiagram: boolean;
  diagramNote: string | null;
  paperLabel: string | null;
  year: number | null;
  /** The uploaded file of the student's own copy, for the diagram page link. */
  uploadId: string | null;
  /** The item's own prompt without the shared stem, and the stem. */
  ownPrompt: string;
  stem: string | null;
}

/** One confirmed item the student can see, in core shape. Null when they cannot see it. */
export async function getPracticeItem(db: Db, userId: string, questionId: string): Promise<PracticeItem | null> {
  const [row] = await db
    .select({ q: question, pq: pastQuestion, stem: questionStem.text })
    .from(pastQuestion)
    .innerJoin(question, eq(question.id, pastQuestion.questionId))
    .leftJoin(questionStem, eq(questionStem.id, pastQuestion.stemId))
    .where(and(eq(pastQuestion.questionId, questionId), visibleTo(userId)));
  if (row === undefined) return null;
  const [mine] = await db
    .select({ uploadId: pastQuestionContribution.uploadId })
    .from(pastQuestionContribution)
    .where(and(eq(pastQuestionContribution.questionId, questionId), eq(pastQuestionContribution.userId, userId), isNull(pastQuestionContribution.withdrawnAt)));
  return {
    questionId,
    question: toCoreQuestion(row.q, { keyClass: row.pq.keyClass, stem: row.stem }),
    moduleId: row.pq.moduleId,
    source: row.pq.sourceKind === "assignment" ? "assignment" : "past_paper",
    itemType: row.pq.itemType,
    keyClass: row.pq.keyClass,
    keyStatus: row.q.keyStatus,
    number: row.pq.number,
    marks: row.pq.marks,
    needsDiagram: row.pq.needsDiagram,
    diagramNote: row.pq.diagramNote,
    paperLabel: row.pq.paperLabel,
    year: row.pq.year,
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
    .where(and(eq(agentRun.userId, userId), eq(agentRun.role, role), sql`${agentRun.createdAt} >= ${since}`));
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
