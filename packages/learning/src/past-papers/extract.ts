import {
  checkItemFields,
  cleanOptions,
  normalizeItemNumber,
  normalizeQuestionText,
  parentNumber,
  PAST_ITEM_TYPES,
  PRINTED_ANSWER_MAX_CHARS,
  type CodeLanguage,
  type PastItemType,
} from "@tutorio/core";
import { fail, ok, type Env, type Scope } from "../env";
import type { Result } from "../types";
import { PAPER_EXTRACT_ROLE, PaperExtractionSchema, type PaperExtractionOutput } from "./agents";
import { callPaperModel } from "./model";
import { extractPrompt } from "./prompts";

/** Windows of up to 15,000 characters with 1,000 characters of overlap, at most 6 (E-005 acceptance 8). */
export const EXTRACT_WINDOW = { chars: 15_000, overlap: 1_000, maxWindows: 6 } as const;
/** D-33: per paper extraction 8 calls and 200,000 tokens. */
export const EXTRACT_BUDGET = { maxCalls: 8, maxTokens: 200_000 } as const;
/** Student-facing note codes a failed extraction leaves on the paper. */
export type ExtractionNote = "too_long_for_extraction" | "ai_unavailable" | "no_questions_found";

export interface ExtractedItem {
  /** Normalised (`1b(ii)`). */
  number: string;
  parent: string | null;
  stemKey: string | null;
  /** The question text. A program shown in the question is appended as a fenced code block. */
  prompt: string;
  itemType: PastItemType;
  marks: number | null;
  options: { id: string; text: string }[];
  /** The program shown in the question (already inside `prompt`), and its language. */
  code: string | null;
  codeLanguage: CodeLanguage | null;
  diagramNote: string | null;
  /** Concept ids of the module's map; empty means the item needs a tag. */
  conceptIds: string[];
  printedAnswer: string | null;
}

export interface Extraction {
  paper: { year: number | null; session: string | null; semester: "first" | "second" | null; label: string | null };
  stems: { key: string; text: string }[];
  items: ExtractedItem[];
  /** Codes only (`item_dropped:empty_prompt`, ...), never text from the paper. */
  problems: string[];
}

/**
 * Cuts the text into windows at line breaks, each overlapping the previous by about `overlap` characters. Null when it
 * would take more than `maxWindows`.
 */
export function splitWindows(text: string, w: { chars: number; overlap: number; maxWindows: number } = EXTRACT_WINDOW): string[] | null {
  const t = text.replace(/\r\n?/g, "\n").trim();
  if (t === "") return [];
  if (t.length <= w.chars) return [t];
  const out: string[] = [];
  let start = 0;
  for (;;) {
    if (out.length >= w.maxWindows) return null;
    let end = Math.min(start + w.chars, t.length);
    if (end < t.length) {
      const nl = t.lastIndexOf("\n", end);
      if (nl > start + w.chars / 2) end = nl;
    }
    out.push(t.slice(start, end).trim());
    if (end >= t.length) return out;
    let next = end - w.overlap;
    const nl = t.indexOf("\n", next);
    if (nl >= 0 && nl < end) next = nl + 1;
    start = next > start ? next : end;
  }
}

const num = (s: string): number | null => {
  const n = Number.parseFloat(s.replace(/[^0-9.]/g, ""));
  return Number.isFinite(n) ? n : null;
};

const SEMESTERS = ["first", "second"] as const;

function cleanMeta(paper: PaperExtractionOutput["result"]["paper"]): Extraction["paper"] {
  const year = Number.parseInt(paper.year.trim(), 10);
  const semester = SEMESTERS.find((s) => s === paper.semester.trim().toLowerCase()) ?? null;
  const session = paper.session.trim().slice(0, 20);
  const label = paper.label.trim().slice(0, 80);
  return {
    year: Number.isInteger(year) && year >= 1990 && year <= 2100 ? year : null,
    session: session === "" ? null : session,
    semester,
    label: label === "" ? null : label,
  };
}

/** The answer printed on the paper, in the form the item's key takes: an option id for multiple choice. */
function cleanPrinted(raw: string, itemType: PastItemType, options: readonly { id: string; text: string }[]): string | null {
  const text = raw.trim();
  if (text === "") return null;
  if (itemType !== "mcq") return text.slice(0, PRINTED_ANSWER_MAX_CHARS);
  const id = text.toLowerCase().replace(/[().\s]/g, "");
  if (options.some((o) => o.id === id)) return id;
  const byText = options.find((o) => o.text.trim().toLowerCase() === text.toLowerCase());
  return byText?.id ?? null;
}

/** A program shown in the question goes into the prompt as a fenced block, so it travels with the question. */
function withCode(prompt: string, code: string, language: CodeLanguage): string {
  const body = code.replace(/```/g, "'''").trimEnd();
  return `${prompt.trim()}\n\n\`\`\`${language}\n${body}\n\`\`\``;
}

type RawItem = PaperExtractionOutput["result"]["items"][number];

function validateItem(raw: RawItem, labels: ReadonlyMap<string, string>, problems: string[]): Omit<ExtractedItem, "stemKey"> & { stemKey: string } | null {
  const number = normalizeItemNumber(raw.number);
  if (number === null) {
    problems.push("item_dropped:bad_number");
    return null;
  }
  const typed = PAST_ITEM_TYPES.find((t) => t === raw.item_type.trim().toLowerCase());
  const code = raw.code.trim();
  const language: CodeLanguage = raw.code_language.trim().toLowerCase() === "c" ? "c" : "python";
  const composed = code === "" ? raw.prompt : withCode(raw.prompt, code, language);
  let itemType: PastItemType = typed ?? (cleanOptions(raw.options).length >= 2 ? "mcq" : "short_answer");
  const marks = num(raw.marks);
  let checked = checkItemFields({ itemType, prompt: composed, marks, options: raw.options });
  if (!checked.ok && checked.error === "too_few_options") {
    // Options that do not survive validation: keep the question as a written answer rather than losing it.
    problems.push("options_dropped");
    itemType = "short_answer";
    checked = checkItemFields({ itemType, prompt: composed, marks, options: [] });
  }
  if (!checked.ok) {
    problems.push(`item_dropped:${checked.error}`);
    return null;
  }
  const conceptIds = [...new Set(raw.concept_labels.map((l) => labels.get(l.trim().toLowerCase())).filter((id): id is string => id !== undefined))].slice(0, 3);
  if (conceptIds.length === 0) problems.push("needs_tag");
  const note = raw.diagram_note.trim().slice(0, 300);
  return {
    number,
    parent: parentNumber(number),
    stemKey: raw.stem_key.trim(),
    prompt: checked.prompt,
    itemType,
    marks: checked.marks,
    options: checked.options,
    code: code === "" ? null : code,
    codeLanguage: code === "" ? null : language,
    diagramNote: note === "" ? null : note,
    conceptIds,
    printedAnswer: cleanPrinted(raw.printed_answer, itemType, checked.options),
  };
}

/**
 * Splits a document into question items (C-8). One model call per window, each retried once; items repeated in the
 * overlap are kept once (the longer copy, since a question at the edge of a window is cut short there). Everything the
 * model returns is checked in code. On failure the message is the note code to show: `too_long_for_extraction`,
 * `ai_unavailable` or `no_questions_found`.
 */
export async function extractQuestionItems(
  env: Env,
  scope: Scope,
  input: { text: string; concepts: readonly { id: string; name: string; description: string }[]; purpose: "past_paper" | "assignment" },
): Promise<Result<Extraction>> {
  const windows = splitWindows(input.text);
  if (windows === null) return fail("invalid_input", "too_long_for_extraction");
  if (windows.length === 0) return fail("generation_failed", "no_questions_found");

  const labelled = input.concepts.map((c, i) => ({ label: `c${String(i + 1)}`, ...c }));
  const labels = new Map(labelled.map((c) => [c.label, c.id]));
  const meta: Extraction["paper"] = { year: null, session: null, semester: null, label: null };
  const stems: { key: string; text: string }[] = [];
  const stemByText = new Map<string, string>();
  const items: ExtractedItem[] = [];
  const indexByNumber = new Map<string, number>();
  const problems: string[] = [];

  for (const [i, window] of windows.entries()) {
    const prompt = extractPrompt({ window, index: i, total: windows.length, concepts: labelled.map((c) => ({ label: c.label, name: c.name, description: c.description })), purpose: input.purpose });
    let out: PaperExtractionOutput | null = null;
    for (let attempt = 0; attempt < 2 && out === null; attempt++) {
      out = await callPaperModel(env, scope, { tier: "standard", role: PAPER_EXTRACT_ROLE, ...prompt, schema: PaperExtractionSchema, inputReference: `window:${String(i + 1)}` });
    }
    if (out === null) return fail("generation_failed", "ai_unavailable");

    const m = cleanMeta(out.result.paper);
    meta.year ??= m.year;
    meta.session ??= m.session;
    meta.semester ??= m.semester;
    meta.label ??= m.label;

    // Stem keys are only meaningful inside their own window; the same passage in two windows is stored once.
    const keyOf = new Map<string, string>();
    for (const s of out.result.stems) {
      const text = s.text.trim().slice(0, 8000);
      const norm = normalizeQuestionText(text);
      if (text === "" || norm === "") continue;
      let key = stemByText.get(norm);
      if (key === undefined) {
        key = `s${String(stems.length + 1)}`;
        stemByText.set(norm, key);
        stems.push({ key, text });
      }
      keyOf.set(s.key.trim(), key);
    }

    for (const raw of out.result.items) {
      const v = validateItem(raw, labels, problems);
      if (v === null) continue;
      const item: ExtractedItem = { ...v, stemKey: keyOf.get(v.stemKey) ?? null };
      const at = indexByNumber.get(item.number);
      if (at === undefined) {
        indexByNumber.set(item.number, items.length);
        items.push(item);
      } else if (item.prompt.length > (items[at]?.prompt.length ?? 0)) {
        items[at] = item;
      }
    }
  }

  if (items.length === 0) return fail("generation_failed", "no_questions_found");
  // Stems nobody points to are dropped.
  const used = new Set(items.flatMap((it) => (it.stemKey === null ? [] : [it.stemKey])));
  return ok({ paper: meta, stems: stems.filter((s) => used.has(s.key)), items, problems });
}
