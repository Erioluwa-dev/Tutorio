import type { KeyValue, MarkingScheme } from "@tutorio/core";
import {
  addKeyEvidence,
  finishMarkSchemeLink,
  getMarkSchemeLink,
  getMaterialUpload,
  getOwnPaper,
  listMaterialChunks,
  listKeyPaperItems,
  makeKeysEligible,
  upsertMarkSchemeLink,
  withdrawKeyEvidence,
  type KeyPaperItem,
} from "@tutorio/db";
import { fail, ok } from "../env";
import type { Result } from "../types";
import { KEY_ROLES, MarkSchemeExtractSchema, type MarkSchemeExtractOutput } from "./agents";
import { normalizeItemNumber } from "@tutorio/core";
import { normalizeOptionId } from "./numbers";
import { budgetedCall, JOB_KEYS_MARK_SCHEME, JOB_KEYS_RESOLVE, keyLimits, MAX_KEY_ANSWER_CHARS, startWork, type KeyDeps } from "./pipeline";
import { markSchemeExtractPrompt } from "./prompts";

/**
 * Mark schemes (E-007 acceptance 1, D-22). The student links a mark-scheme upload to one of their own past papers; the
 * scheme is read by `markscheme.extract` and matched to the paper's items by normalised number. Each matched item gets
 * `mark_scheme` evidence tagged with the upload, so deleting the upload withdraws exactly that evidence.
 */

/** Unmatched numbers kept on a link: enough to show the student, never content. */
const MAX_UNMATCHED = 200;

/** Links the upload to the paper and, once the upload is ready, queues the matching. Re-linking withdraws earlier evidence. */
export async function linkMarkScheme(deps: KeyDeps, userId: string, uploadId: string, paperId: string): Promise<Result<null>> {
  const upload = await getMaterialUpload(deps.db, userId, uploadId);
  const paper = await getOwnPaper(deps.db, userId, paperId);
  if (upload === null || paper === null) return fail("not_found", "We could not find that file or paper.");
  if (upload.kind !== "mark_scheme" || upload.moduleId === null || upload.moduleId !== paper.moduleId) {
    return fail("invalid_input", "Choose a past paper from the same course as this mark scheme.");
  }
  await withdrawKeyEvidence(deps.db, { uploadId }, deps.now());
  await upsertMarkSchemeLink(deps.db, { uploadId, paperId, userId }, deps.now());
  if (upload.status === "ready") await deps.jobs.enqueue({ kind: JOB_KEYS_MARK_SCHEME, dedupeKey: uploadId, payload: { uploadId }, userId });
  return ok(null);
}

/** Splits text into windows of at most `size` characters, cut at line breaks where possible. */
export function windows(text: string, size: number): string[] {
  const out: string[] = [];
  let rest = text.trim();
  while (rest.length > 0) {
    if (rest.length <= size) {
      out.push(rest);
      break;
    }
    const cut = rest.lastIndexOf("\n", size);
    const at = cut > size / 2 ? cut : size;
    out.push(rest.slice(0, at).trim());
    rest = rest.slice(at).trim();
  }
  return out;
}

type Entry = MarkSchemeExtractOutput["result"]["items"][number];

/** The evidence value a mark-scheme entry gives an item, or null when it cannot key it (D-34 cap, MCQ letter not an option). */
export function markSchemeValue(item: KeyPaperItem, entry: Entry, maxPoints: number): KeyValue | null {
  const answer = entry.answer.trim();
  const points = entry.marking_points
    .map((p, i) => ({ id: `p${String(i + 1)}`, description: p.description.trim(), marks: p.marks }))
    .filter((p) => p.description !== "");
  if (item.answerType === "multiple_choice") {
    const id = normalizeOptionId(answer);
    return id !== null && item.options.some((o) => o.id.toLowerCase() === id) ? { kind: "answer", answer: id } : null;
  }
  if (item.keyClass === "open" && points.length > 0) {
    if (points.length > maxPoints || points.some((p) => !Number.isFinite(p.marks) || p.marks <= 0 || p.description.length > 300)) return null;
    // Half the points (at least one) make a partly correct answer; marks per point stay in the evidence row (D-34).
    const scheme: MarkingScheme = { points, partial_min: Math.max(1, Math.ceil(points.length / 2)) };
    return { kind: "marking", scheme };
  }
  if (answer === "" || answer.length > MAX_KEY_ANSWER_CHARS) return null;
  return { kind: "answer", answer };
}

export type MarkSchemeMatch =
  | { status: "matched"; matched: number; unmatched: string[] }
  | { status: "waiting" | "not_found" | "too_long" }
  | { status: "failed"; reason: "ai_unavailable" | "budget" };

/**
 * Reads a linked mark scheme and writes its evidence. Idempotent: evidence an earlier attempt wrote for the upload is
 * withdrawn first. Waits (writes nothing) while the upload is not ready or the paper is not confirmed.
 */
export async function matchMarkScheme(deps: KeyDeps, uploadId: string): Promise<MarkSchemeMatch> {
  const { db } = deps;
  const limits = keyLimits(deps);
  const link = await getMarkSchemeLink(db, uploadId);
  if (link === null) return { status: "not_found" };
  const upload = await getMaterialUpload(db, link.userId, uploadId);
  const paper = await getOwnPaper(db, link.userId, link.paperId);
  if (upload === null || paper === null || upload.moduleId === null) return { status: "not_found" };
  if (upload.status !== "ready" || paper.status !== "confirmed") return { status: "waiting" };

  const items = await listKeyPaperItems(db, link.userId, link.paperId);
  const byNumber = new Map<string, KeyPaperItem>();
  for (const it of items) {
    const n = normalizeItemNumber(it.number) ?? it.number;
    if (!byNumber.has(n)) byNumber.set(n, it);
  }
  const text = (await listMaterialChunks(db, link.userId, uploadId)).map((c) => c.text).join("\n");
  const parts = windows(text, limits.markSchemeWindowChars);
  if (parts.length > limits.markSchemeMaxWindows) {
    await finishMarkSchemeLink(db, uploadId, { status: "failed", matched: 0, unmatched: [] });
    return { status: "too_long" };
  }

  const w = startWork(deps, link.userId, upload.moduleId, { maxCalls: limits.markSchemeCalls, maxTokens: limits.markSchemeTokens });
  const entries = new Map<string, Entry>();
  const unmatched: string[] = [];
  const numbers = [...byNumber.keys()];
  for (const part of parts) {
    let out = null;
    for (let attempt = 0; attempt < 2 && out === null && !w.budget; attempt++) {
      out = await budgetedCall(w, { tier: "standard", role: KEY_ROLES.markSchemeExtract, ...markSchemeExtractPrompt(part, numbers), schema: MarkSchemeExtractSchema, inputReference: `upload:${uploadId}` });
    }
    if (out === null) return { status: "failed", reason: w.budget ? "budget" : "ai_unavailable" };
    for (const e of out.output.result.items) {
      const n = normalizeItemNumber(e.number);
      if (n === null) continue;
      if (!entries.has(n)) entries.set(n, e);
    }
  }

  await withdrawKeyEvidence(db, { uploadId }, deps.now());
  const matchedIds: string[] = [];
  for (const [n, entry] of entries) {
    const item = byNumber.get(n);
    const value = item === undefined ? null : markSchemeValue(item, entry, limits.maxMarkingPoints);
    if (item === undefined || value === null) {
      if (unmatched.length < MAX_UNMATCHED) unmatched.push(n);
      continue;
    }
    await addKeyEvidence(db, { questionId: item.questionId, source: "mark_scheme", verdict: "proposes", value, uploadId }, deps.now());
    matchedIds.push(item.questionId);
  }
  await finishMarkSchemeLink(db, uploadId, { status: "matched", matched: matchedIds.length, unmatched });
  // New mark-scheme evidence makes the items eligible at once (acceptance 2).
  await makeKeysEligible(db, matchedIds, deps.now());
  for (const questionId of matchedIds) {
    await deps.jobs.enqueue({ kind: JOB_KEYS_RESOLVE, dedupeKey: questionId, payload: { questionId }, userId: link.userId });
  }
  return { status: "matched", matched: matchedIds.length, unmatched };
}
