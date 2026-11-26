import type { Question, StudyNoteContent, VisualSpec } from "@tutorio/core";
import { stripNoteMarkers } from "./citations";

export interface LeakTarget {
  id: string;
  prompt: string;
  answers: string[];
  /** Distinctive names from the prompt (function names); they tell a real leak from a coincidental "5". */
  identifiers: string[];
}

const WINDOW = { standard: 6, strict: 4 } as const;
const ANSWER_DISCLOSURE = /\b(?:answer(?:\s+key)?|solution|correct\s+(?:choice|option)|output|(?:final|expected)\s+result)\s*(?:is\b|was\b|equals\b|[:=])\s*(?:exactly\s+)?/gi;
const ANSWER_END = /[.!?,;](?=\s|$)|\r?\n/;
// Keys this common appear in any explanation, so on their own they say nothing about a specific question.
const GENERIC_KEYS = new Set(["none", "true", "false", "yes", "no", "0", "1"]);
const IDENTIFIER_STOPWORDS = new Set(["what", "which", "this", "that", "when", "does", "print", "return", "returns", "python", "code", "program", "function", "value", "number"]);

/** Lowercased word/number tokens; numbers are canonicalised so "6.0" and "6" agree. */
function tokens(text: string): string[] {
  return (text.toLowerCase().match(/[a-z0-9_]+(?:\.[0-9]+)?/g) ?? []).map((t) => {
    const n = /^[0-9]+(?:\.[0-9]+)?$/.test(t) ? Number(t) : NaN;
    return Number.isFinite(n) ? String(n) : t;
  });
}

function containsSequence(haystack: readonly string[], needle: readonly string[]): boolean {
  if (needle.length === 0 || needle.length > haystack.length) return false;
  for (let i = 0; i + needle.length <= haystack.length; i++) {
    if (needle.every((t, j) => haystack[i + j] === t)) return true;
  }
  return false;
}

function answersOf(q: Question): string[] {
  if (q.expected_answer === undefined) return [];
  if (q.answer_type === "exact_value") return [q.expected_answer];
  if (q.answer_type === "multiple_choice") {
    const text = q.options?.find((o) => o.id === q.expected_answer)?.text;
    return text === undefined ? [] : [text];
  }
  return [];
}

function identifiersOf(prompt: string): string[] {
  const found = new Set<string>();
  for (const m of prompt.matchAll(/\bdef\s+([A-Za-z_]\w*)|\b([A-Za-z_]\w{2,})\(/g)) {
    const name = (m[1] ?? m[2] ?? "").toLowerCase();
    if (name !== "" && !IDENTIFIER_STOPWORDS.has(name)) found.add(name);
  }
  return [...found];
}

export function leakTargets(questions: readonly Question[], options: { includeRubrics?: boolean } = {}): LeakTarget[] {
  return questions.map((q) => ({
    id: q.id,
    prompt: q.prompt,
    answers: options.includeRubrics === true && q.rubric !== undefined
      ? [...answersOf(q), ...q.rubric.must_include.map((item) => item.description)]
      : answersOf(q),
    identifiers: identifiersOf(q.prompt),
  }));
}

function isGenericKey(answerTokens: readonly string[]): boolean {
  const joined = answerTokens.join(" ");
  return joined.length <= 2 || GENERIC_KEYS.has(joined);
}

function normalizeAnswer(text: string): string {
  const value = text.trim().replace(/^["'`*]+|["'`*]+$/g, "").trim().toLowerCase().replace(/\s+/g, " ");
  return /^[+-]?\d+(?:\.\d+)?$/.test(value) ? String(Number(value)) : value;
}

/**
 * Ids of targets the text gives away: a run of the target's prompt, or its key as whole tokens.
 * Fails closed, so a false positive only removes content. In standard mode a generic key ("5", "None")
 * counts when a prompt identifier appears too. Sheet prose also checks short keys after explicit answer cues.
 * Strict mode checks all keys.
 */
export function leakingTargets(
  text: string,
  targets: readonly LeakTarget[],
  strictness: "standard" | "strict",
  options: { explicitShortKeys?: boolean } = {},
): string[] {
  const words = tokens(text);
  if (words.length === 0) return [];
  const declarations = options.explicitShortKeys === true
    ? new Set([...text.matchAll(ANSWER_DISCLOSURE)].map((cue) => {
        const clause = text.slice(cue.index + cue[0].length).split(ANSWER_END, 1)[0] ?? "";
        return normalizeAnswer(clause);
      }))
    : null;
  const leaked: string[] = [];
  for (const t of targets) {
    const promptWords = tokens(t.prompt);
    const size = Math.min(WINDOW[strictness], promptWords.length);
    let hit = false;
    for (let i = 0; !hit && size >= 3 && i + size <= promptWords.length; i++) {
      hit = containsSequence(words, promptWords.slice(i, i + size));
    }
    if (!hit) {
      const identifierSeen = t.identifiers.some((id) => words.includes(id));
      hit = t.answers.some((a) => {
        const key = tokens(a);
        if (!containsSequence(words, key)) return false;
        return strictness === "strict" || !isGenericKey(key) || identifierSeen ||
          declarations?.has(normalizeAnswer(a)) === true;
      });
    }
    if (hit) leaked.push(t.id);
  }
  return leaked;
}

function stringLeaves(value: unknown, out: string[] = []): string[] {
  if (typeof value === "string") out.push(value);
  else if (Array.isArray(value)) for (const v of value) stringLeaves(v, out);
  else if (typeof value === "object" && value !== null) {
    for (const [k, v] of Object.entries(value)) if (k !== "kind") stringLeaves(v, out);
  }
  return out;
}

export interface ScrubContext {
  /** Unseen transfer items across the curriculum; checked in standard mode on every text field. */
  transfer: readonly LeakTarget[];
  /** Every unseen item; `tryNext` is checked against all of them in strict mode. */
  unseen: readonly LeakTarget[];
  fallbackTldr: string;
}

/** Removes whatever leaks: a bad tldr is replaced, a bad idea/pitfall/example/visual dropped. `dropped` lists section paths. */
export function scrubNote(
  content: StudyNoteContent,
  visual: VisualSpec | null,
  ctx: ScrubContext,
): { content: StudyNoteContent; visual: VisualSpec | null; dropped: string[] } {
  const dropped: string[] = [];
  const hasRefs = content.schemaVersion === 2 && content.citations.length > 0;
  const leaks = (text: string): boolean => leakingTargets(hasRefs ? stripNoteMarkers(text) : text, ctx.transfer, "standard").length > 0;

  const tldr = leaks(content.tldr) ? ctx.fallbackTldr : content.tldr;
  if (tldr !== content.tldr) dropped.push("tldr");

  const keyIdeas = content.keyIdeas.filter((s, i) => {
    const bad = leaks(s);
    if (bad) dropped.push(`keyIdeas[${String(i)}]`);
    return !bad;
  });
  const pitfalls = content.pitfalls.filter((p, i) => {
    const bad = leaks(p.text);
    if (bad) dropped.push(`pitfalls[${String(i)}]`);
    return !bad;
  });

  const example = content.workedExample;
  const exampleBad = example !== null && stringLeaves([example.prompt, example.answer, example.steps]).some(leaks);
  if (exampleBad) dropped.push("workedExample");

  const tryNextBad = content.tryNext !== null && leakingTargets(content.tryNext, ctx.unseen, "strict").length > 0;
  if (tryNextBad) dropped.push("tryNext");

  const visualBad = visual !== null && stringLeaves(visual).some(leaks);
  if (visualBad) dropped.push("visual");

  return {
    content: {
      ...content,
      tldr,
      keyIdeas,
      pitfalls,
      workedExample: exampleBad ? null : example,
      tryNext: tryNextBad ? null : content.tryNext,
    },
    visual: visualBad ? null : visual,
    dropped,
  };
}
