import type { ItemPatch, LearningError, PastPaperService, QuestionPracticeService, PracticeResult } from "@tutorio/learning";
import { PAST_ITEM_TYPES } from "@tutorio/core";
import { z } from "zod";
import { friendlyMessage, type Outcome } from "./learning-actions";

const INVALID = "Please check what you entered and try again.";
const id = z.string().trim().min(1).max(200);

/** Past-paper errors carry messages written for students (never provider text), so they are shown as they are. */
function failure(error: LearningError): Outcome<never> {
  return { ok: false, message: error.code === "not_found" ? friendlyMessage("not_found") : error.message };
}

const done = <T,>(r: { ok: true; value: T } | { ok: false; error: LearningError }): Outcome<T> => (r.ok ? { ok: true, value: r.value } : failure(r.error));

const optionalText = z.string().max(5000);
const patchSchema = z.object({
  questionId: id,
  number: z.string().trim().max(40).optional(),
  prompt: optionalText.optional(),
  itemType: z.enum(PAST_ITEM_TYPES).optional(),
  /** "" clears the marks. */
  marks: z.union([z.literal(""), z.coerce.number()]).optional(),
  options: z.array(z.object({ id: z.string().max(10), text: z.string().max(600) })).max(8).optional(),
  conceptIds: z.array(id).max(5).optional(),
  printedAnswer: z.string().max(2500).optional(),
});

export async function editItemFlow(svc: PastPaperService, userId: string, raw: unknown): Promise<Outcome<null>> {
  const p = patchSchema.safeParse(raw);
  if (!p.success) return { ok: false, message: INVALID };
  const { questionId, marks, ...rest } = p.data;
  const defined = Object.fromEntries(Object.entries({ ...rest, marks: marks === "" ? null : marks }).filter(([, v]) => v !== undefined));
  const patch = defined as ItemPatch;
  return done(await svc.editItem(userId, questionId, patch));
}

const splitSchema = z.object({ questionId: id, numbers: z.tuple([z.string().max(40), z.string().max(40)]), prompts: z.tuple([z.string().max(5000), z.string().max(5000)]) });
export async function splitItemFlow(svc: PastPaperService, userId: string, raw: unknown): Promise<Outcome<null>> {
  const p = splitSchema.safeParse(raw);
  return p.success ? done(await svc.splitItem(userId, p.data.questionId, { numbers: p.data.numbers, prompts: p.data.prompts })) : { ok: false, message: INVALID };
}

const mergeSchema = z.object({ questionIds: z.tuple([id, id]) });
export async function mergeItemsFlow(svc: PastPaperService, userId: string, raw: unknown): Promise<Outcome<null>> {
  const p = mergeSchema.safeParse(raw);
  return p.success ? done(await svc.mergeItems(userId, p.data.questionIds)) : { ok: false, message: INVALID };
}

const questionSchema = z.object({ questionId: id });
export async function deleteItemFlow(svc: PastPaperService, userId: string, raw: unknown): Promise<Outcome<null>> {
  const p = questionSchema.safeParse(raw);
  return p.success ? done(await svc.deleteItem(userId, p.data.questionId)) : { ok: false, message: INVALID };
}

const paperSchema = z.object({ paperId: id });
export async function confirmPaperFlow(svc: PastPaperService, userId: string, raw: unknown): Promise<Outcome<{ confirmed: number; merged: number }>> {
  const p = paperSchema.safeParse(raw);
  return p.success ? done(await svc.confirmPaper(userId, p.data.paperId)) : { ok: false, message: INVALID };
}

const sharingSchema = paperSchema.extend({ on: z.boolean() });
export async function setPaperSharingFlow(svc: PastPaperService, userId: string, raw: unknown): Promise<Outcome<{ merged: number; split: number }>> {
  const p = sharingSchema.safeParse(raw);
  return p.success ? done(await svc.setPaperSharing(userId, p.data.paperId, p.data.on)) : { ok: false, message: INVALID };
}

export async function retryPaperFlow(svc: PastPaperService, userId: string, raw: unknown): Promise<Outcome<{ jobId: string }>> {
  const p = paperSchema.safeParse(raw);
  return p.success ? done(await svc.retryExtraction(userId, p.data.paperId)) : { ok: false, message: INVALID };
}

const answerSchema = z.object({ questionId: id, response: z.string().max(4000) });
export async function submitPracticeFlow(svc: QuestionPracticeService, userId: string, raw: unknown): Promise<Outcome<PracticeResult>> {
  const p = answerSchema.safeParse(raw);
  return p.success ? done(await svc.submit(userId, p.data.questionId, { response: p.data.response })) : { ok: false, message: INVALID };
}

export async function explainFlow(svc: QuestionPracticeService, userId: string, raw: unknown): Promise<Outcome<{ explanation: string; caveat: string | null }>> {
  const p = questionSchema.safeParse(raw);
  return p.success ? done(await svc.explain(userId, p.data.questionId)) : { ok: false, message: INVALID };
}
