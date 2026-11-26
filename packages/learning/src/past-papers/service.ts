import {
  checkItemFields,
  normalizeItemNumber,
  PAST_ITEM_TYPES,
  PAST_MAX_OPTIONS,
  PAST_PROMPT_MAX_CHARS,
  PRINTED_ANSWER_MAX_CHARS,
  type KeyStatus,
  type PastItemType,
} from "@tutorio/core";
import {
  confirmPaper as confirmPaperRows,
  deletePaperItem,
  editPaperItem,
  getModule,
  getPaperForUser,
  isEnrolledInModule,
  listModuleConceptNames,
  listPaperItems,
  listPapers as listPaperRows,
  listSharedPaperItems,
  mergePaperItems,
  resetFailedPaper,
  splitPaperItem,
  type ItemEditError,
  type ItemEditResult,
  type ItemPatch,
  type PaperItemRow,
  type PaperListRow,
  type PaperSharingChange,
} from "@tutorio/db";
import { fail, ok } from "../env";
import type { LearningErrorCode, Result } from "../types";
import { JOB_EXTRACT_PAPER, type PastPaperOptions } from "./env";
import { setPaperSharing } from "./sharing";

export type { ItemPatch } from "@tutorio/db";

/** What the student reads when extraction failed or found nothing. Keyed by the note code on the paper. */
export const PAPER_NOTE_MESSAGES: Record<string, string> = {
  too_long_for_extraction: "This paper is too long to read in one go. Try uploading it in parts.",
  ai_unavailable: "We couldn't read this paper just now. You can try again in a few minutes.",
  no_questions_found: "We couldn't find any questions in this file. Check that it is a past paper, or delete it and upload a clearer copy.",
};

export interface StatusCounts {
  verified: number;
  proposed: number;
  unkeyed: number;
  disputed: number;
}

export interface PastPaperSummary {
  id: string;
  moduleId: string;
  uploadId: string;
  fileName: string;
  label: string | null;
  year: number | null;
  session: string | null;
  semester: "first" | "second" | null;
  status: "awaiting_map" | "extracting" | "review" | "confirmed" | "failed";
  shareRequested: boolean;
  itemCount: number;
  /** The reason to show a student when `status` is `failed`. */
  message: string | null;
  createdAt: string;
  counts: StatusCounts;
  /** Items without a concept tag (they must be tagged or deleted before the paper can be confirmed). */
  needsTag: number;
}

export interface PaperItemView {
  questionId: string;
  /** The item to practise (the earlier copy when this one was merged into it). */
  practiceId: string;
  number: string;
  parent: string | null;
  stem: string | null;
  prompt: string;
  itemType: PastItemType;
  marks: number | null;
  options: { id: string; text: string }[];
  concepts: { id: string; name: string }[];
  needsTag: boolean;
  needsDiagram: boolean;
  diagramNote: string | null;
  keyStatus: KeyStatus | null;
  /** The answer printed on the paper, while the item is still a draft. */
  printedAnswer: string | null;
  confirmed: boolean;
  retired: boolean;
  merged: boolean;
}

export interface PastPaperView extends PastPaperSummary {
  sharingScope: { code: string; institution: string };
  items: PaperItemView[];
  /** The module's concepts, to tag an item with. */
  concepts: { id: string; name: string }[];
}

export interface ModuleItemView {
  practiceId: string;
  number: string;
  prompt: string;
  paperId?: string;
  paperLabel: string | null;
  year: number | null;
  keyStatus: KeyStatus | null;
  concepts: string[];
  needsDiagram: boolean;
}

export interface SplitInput {
  numbers: [string, string];
  prompts: [string, string];
}

export interface PastPaperService {
  listPapers(userId: string, moduleId: string): Promise<Result<PastPaperSummary[]>>;
  /** Confirmed items the student can practise, one per question, for the course page. */
  listModuleItems(userId: string, moduleId: string): Promise<Result<ModuleItemView[]>>;
  getPaper(userId: string, paperId: string): Promise<Result<PastPaperView>>;
  setPaperSharing(userId: string, paperId: string, on: boolean): Promise<Result<PaperSharingChange>>;
  editItem(userId: string, questionId: string, patch: ItemPatch): Promise<Result<null>>;
  splitItem(userId: string, questionId: string, at: SplitInput): Promise<Result<null>>;
  mergeItems(userId: string, questionIds: [string, string]): Promise<Result<null>>;
  deleteItem(userId: string, questionId: string): Promise<Result<null>>;
  /** `confirmed`: items now confirmed in this paper; `merged`: how many of those were merged into an earlier copy. */
  confirmPaper(userId: string, paperId: string): Promise<Result<{ confirmed: number; merged: number }>>;
  /** A failed paper is read again (the student's retry). */
  retryExtraction(userId: string, paperId: string): Promise<Result<{ jobId: string }>>;
}

const DETAIL_MESSAGES: Record<string, string> = {
  empty_prompt: "The question can't be empty.",
  prompt_too_long: `A question can be at most ${String(PAST_PROMPT_MAX_CHARS)} characters.`,
  too_few_options: "A multiple-choice question needs 2 to 8 options.",
  different_papers: "Only parts of the same paper can be joined.",
};

const EDIT_ERRORS: Record<ItemEditError, { code: LearningErrorCode; message: string }> = {
  not_found: { code: "not_found", message: "question not found" },
  shared: { code: "conflict", message: "Someone else has this question too, so it can't be changed." },
  invalid: { code: "invalid_input", message: "Check the question and try again." },
  duplicate_number: { code: "invalid_input", message: "Another question in this paper already has that number." },
  unknown_concept: { code: "invalid_input", message: "Choose a topic from this course's list." },
  answer_locked: { code: "conflict", message: "The answer can only be changed before the paper is confirmed." },
  not_a_draft: { code: "conflict", message: "This question was already confirmed." },
};

function editFailure(result: Extract<ItemEditResult, { ok: false }>): ReturnType<typeof fail> {
  const e = EDIT_ERRORS[result.error];
  return fail(e.code, result.detail !== undefined ? (DETAIL_MESSAGES[result.detail] ?? e.message) : e.message);
}

const BAD_NUMBER = "That isn't a question number such as 1, 2a or 3b(ii).";

/** The student's edit, cleaned: only fields that are present and well-formed pass. Null with a message when one is not. */
function cleanPatch(raw: ItemPatch): { ok: true; patch: ItemPatch } | { ok: false; message: string } {
  const patch: ItemPatch = {};
  if (raw.number !== undefined) {
    const n = normalizeItemNumber(raw.number);
    if (n === null) return { ok: false, message: BAD_NUMBER };
    patch.number = n;
  }
  if (raw.prompt !== undefined) {
    if (typeof raw.prompt !== "string" || raw.prompt.trim() === "") return { ok: false, message: DETAIL_MESSAGES["empty_prompt"] ?? "" };
    if (raw.prompt.trim().length > PAST_PROMPT_MAX_CHARS) return { ok: false, message: DETAIL_MESSAGES["prompt_too_long"] ?? "" };
    patch.prompt = raw.prompt;
  }
  if (raw.itemType !== undefined) {
    if (!PAST_ITEM_TYPES.includes(raw.itemType)) return { ok: false, message: "Choose one of the listed question types." };
    patch.itemType = raw.itemType;
  }
  if (raw.marks !== undefined) {
    if (raw.marks !== null && !(Number.isFinite(raw.marks) && raw.marks > 0 && raw.marks <= 100)) return { ok: false, message: "Marks must be more than 0 and at most 100." };
    patch.marks = raw.marks;
  }
  if (raw.options !== undefined) {
    if (!Array.isArray(raw.options) || raw.options.length > PAST_MAX_OPTIONS) return { ok: false, message: DETAIL_MESSAGES["too_few_options"] ?? "" };
    patch.options = raw.options.map((o) => ({ id: o.id, text: o.text }));
  }
  if (raw.conceptIds !== undefined) {
    if (!Array.isArray(raw.conceptIds) || raw.conceptIds.length > 5) return { ok: false, message: "Choose up to 5 topics." };
    patch.conceptIds = raw.conceptIds.map(String);
  }
  if (raw.printedAnswer !== undefined) {
    if (raw.printedAnswer !== null && raw.printedAnswer.length > PRINTED_ANSWER_MAX_CHARS) return { ok: false, message: "That answer is too long." };
    patch.printedAnswer = raw.printedAnswer;
  }
  return { ok: true, patch };
}

const emptyCounts = (): StatusCounts => ({ verified: 0, proposed: 0, unkeyed: 0, disputed: 0 });

function summarise(p: PaperListRow, items: readonly PaperItemRow[]): PastPaperSummary {
  const counts = emptyCounts();
  for (const it of items) if (it.keyStatus !== null) counts[it.keyStatus] += 1;
  return {
    id: p.id,
    moduleId: p.moduleId,
    uploadId: p.uploadId,
    fileName: p.fileName,
    label: p.label,
    year: p.year,
    session: p.session,
    semester: p.semester,
    status: p.status,
    shareRequested: p.shareRequested,
    itemCount: items.length > 0 ? items.length : p.itemCount,
    message: p.status === "failed" ? (PAPER_NOTE_MESSAGES[p.noteCode ?? ""] ?? PAPER_NOTE_MESSAGES["ai_unavailable"] ?? null) : null,
    createdAt: p.createdAt.toISOString(),
    counts,
    needsTag: items.filter((i) => i.needsTag).length,
  };
}

export function createPastPaperService(opts: PastPaperOptions): PastPaperService {
  const { db, now } = opts;

  async function listPapers(userId: string, moduleId: string): Promise<Result<PastPaperSummary[]>> {
    // A student who left the module keeps access to what they uploaded (the same rule as the file list).
    const papers = await listPaperRows(db, userId, moduleId);
    if (papers.length === 0 && !(await isEnrolledInModule(db, userId, moduleId))) return fail("not_found", "course not found");
    const items = await listPaperItems(db, userId, { moduleId });
    return ok(papers.map((p) => summarise(p, items.filter((i) => i.paperId === p.id))));
  }

  async function listModuleItems(userId: string, moduleId: string): Promise<Result<ModuleItemView[]>> {
    const papers = new Map((await listPaperRows(db, userId, moduleId)).map((p) => [p.id, p]));
    const names = new Map((await listModuleConceptNames(db, moduleId)).map((c) => [c.id, c.name]));
    const items = await listPaperItems(db, userId, { moduleId });
    const conceptNames = (ids: string[]) => ids.flatMap((id) => {
      const name = names.get(id);
      return name === undefined ? [] : [name];
    });
    const visible = new Map<string, ModuleItemView>();
    for (const item of items) {
      if (!item.confirmed || item.paperId === null || visible.has(item.practiceId)) continue;
      const paper = papers.get(item.paperId);
      visible.set(item.practiceId, {
        practiceId: item.practiceId, number: item.number, prompt: item.prompt, paperId: item.paperId,
        paperLabel: paper?.label ?? null, year: paper?.year ?? null, keyStatus: item.keyStatus,
        concepts: conceptNames(item.conceptIds), needsDiagram: item.needsDiagram,
      });
    }
    for (const { conceptIds, ...item } of await listSharedPaperItems(db, userId, moduleId)) {
      if (!visible.has(item.practiceId)) visible.set(item.practiceId, { ...item, paperLabel: null, concepts: conceptNames(conceptIds) });
    }
    return ok([...visible.values()]);
  }

  async function getPaper(userId: string, paperId: string): Promise<Result<PastPaperView>> {
    const paper = await getPaperForUser(db, userId, paperId);
    if (paper === null) return fail("not_found", "paper not found");
    const module = await getModule(db, paper.moduleId);
    if (module === null) return fail("not_found", "paper not found");
    const row = (await listPaperRows(db, userId, paper.moduleId)).find((p) => p.id === paperId);
    if (row === undefined) return fail("not_found", "paper not found");
    const items = await listPaperItems(db, userId, { paperId });
    const concepts = await listModuleConceptNames(db, paper.moduleId);
    const names = new Map(concepts.map((c) => [c.id, c.name]));
    return ok({
      ...summarise(row, items),
      sharingScope: { code: module.code, institution: module.institution },
      items: items.map((i) => ({
        questionId: i.questionId,
        practiceId: i.practiceId,
        number: i.number,
        parent: i.parentNumber,
        stem: i.stem,
        prompt: i.prompt,
        itemType: i.itemType,
        marks: i.marks,
        options: i.options,
        concepts: i.conceptIds.flatMap((c) => (names.has(c) ? [{ id: c, name: names.get(c) ?? c }] : [])),
        needsTag: i.needsTag,
        needsDiagram: i.needsDiagram,
        diagramNote: i.diagramNote,
        keyStatus: i.keyStatus,
        printedAnswer: i.printedAnswer,
        confirmed: i.confirmed,
        retired: i.retired,
        merged: i.merged,
      })),
      concepts,
    });
  }

  async function editItem(userId: string, questionId: string, raw: ItemPatch): Promise<Result<null>> {
    const cleaned = cleanPatch(raw);
    if (!cleaned.ok) return fail("invalid_input", cleaned.message);
    const r = await editPaperItem(db, userId, questionId, cleaned.patch, now());
    return r.ok ? ok(null) : editFailure(r);
  }

  async function splitItem(userId: string, questionId: string, at: SplitInput): Promise<Result<null>> {
    const a = normalizeItemNumber(at.numbers[0]);
    const b = normalizeItemNumber(at.numbers[1]);
    if (a === null || b === null) return fail("invalid_input", BAD_NUMBER);
    for (const prompt of at.prompts) {
      const checked = checkItemFields({ itemType: "short_answer", prompt, marks: null, options: [] });
      if (!checked.ok) return fail("invalid_input", DETAIL_MESSAGES[checked.error] ?? "Check the question and try again.");
    }
    const r = await splitPaperItem(db, userId, questionId, { numbers: [a, b], prompts: at.prompts }, now());
    return r.ok ? ok(null) : editFailure(r);
  }

  async function mergeItems(userId: string, questionIds: [string, string]): Promise<Result<null>> {
    const r = await mergePaperItems(db, userId, questionIds, now());
    return r.ok ? ok(null) : editFailure(r);
  }

  async function deleteItem(userId: string, questionId: string): Promise<Result<null>> {
    const r = await deletePaperItem(db, userId, questionId, now());
    return r.ok ? ok(null) : editFailure(r);
  }

  async function confirmPaper(userId: string, paperId: string): Promise<Result<{ confirmed: number; merged: number }>> {
    const r = await confirmPaperRows(db, userId, paperId, now());
    if (r.ok) return ok({ confirmed: r.confirmed, merged: r.merged });
    switch (r.error) {
      case "not_found":
        return fail("not_found", "paper not found");
      case "not_in_review":
        return fail("conflict", "This paper isn't waiting for review.");
      case "empty":
        return fail("invalid_input", "There are no questions to confirm.");
      case "needs_tag":
        return fail("invalid_input", `${String(r.count ?? 0)} ${r.count === 1 ? "question still needs" : "questions still need"} a topic. Choose one, or delete the question.`);
    }
  }

  async function retryExtraction(userId: string, paperId: string): Promise<Result<{ jobId: string }>> {
    const paper = await getPaperForUser(db, userId, paperId);
    if (paper === null) return fail("not_found", "paper not found");
    if (!(await resetFailedPaper(db, userId, paperId, now()))) return fail("conflict", "This paper isn't waiting for another try.");
    const queued = await opts.jobs.enqueue({ kind: JOB_EXTRACT_PAPER, dedupeKey: paperId, payload: { paperId }, userId, maxAttempts: 1 });
    return ok({ jobId: queued.id });
  }

  return { listPapers, listModuleItems, getPaper, setPaperSharing: (userId, paperId, on) => setPaperSharing(opts, userId, paperId, on),
    editItem, splitItem, mergeItems, deleteItem, confirmPaper, retryExtraction };
}
