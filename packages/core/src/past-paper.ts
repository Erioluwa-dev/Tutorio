import type { PastItemType } from "./key-status";

/**
 * Question numbers and fingerprints for past-paper items (E-005, D-21). Pure and deterministic: the same text always
 * gives the same fingerprint, so a question uploaded twice is recognised without asking a model.
 */

const MAX_NUMBER_CHARS = 20;

/**
 * "Q1 (b)(ii)" -> "1b(ii)". The main number, then a lowercase letter for the first sub-part, then each deeper level
 * in brackets. Decimal numbering ("2.1") keeps its dot. Null when the text is not a question number.
 */
export function normalizeItemNumber(raw: string): string | null {
  let s = raw.normalize("NFKC").trim().toLowerCase();
  s = s.replace(/^(?:question|ques|qn|q)\s*\.?\s*(?:no\.?|number)?\s*/, "").replace(/^(?:no\.?|number)\s*/, "");
  const main = /^(\d{1,3}(?:\.\d{1,2})?)/.exec(s);
  if (main === null) return null;
  const rest = s.slice(main[1]?.length ?? 0).replace(/[\s.:\-_]+/g, "");
  let out = main[1] ?? "";
  if (rest === "") return out;
  // Levels: "(b)", "b", "(ii)"; a bare run of letters after the first level is read as one roman numeral level.
  const levels: string[] = [];
  let i = 0;
  while (i < rest.length) {
    if (rest[i] === "(") {
      const close = rest.indexOf(")", i);
      if (close < 0) return null;
      levels.push(rest.slice(i + 1, close));
      i = close + 1;
    } else if (rest[i] === ")") {
      i += 1;
    } else {
      let j = i;
      while (j < rest.length && rest[j] !== "(" && rest[j] !== ")") j += 1;
      const run = rest.slice(i, j);
      // A bare run at the first level is a single letter; at deeper levels it is one level.
      if (levels.length === 0 && run.length > 1) {
        levels.push(run.slice(0, 1));
        levels.push(run.slice(1));
      } else {
        levels.push(run);
      }
      i = j;
    }
  }
  if (levels.length > 3 || levels.some((l) => !/^[a-z]{1,6}$/.test(l)) || (levels[0]?.length ?? 0) !== 1) return null;
  out += levels[0] ?? "";
  for (const l of levels.slice(1)) out += `(${l})`;
  return out.length <= MAX_NUMBER_CHARS ? out : null;
}

/** The text of a question as compared for duplicates: NFKC, lowercase, numbering and punctuation gone, options sorted. */
export function normalizeQuestionText(text: string, options: readonly string[] = []): string {
  const clean = (t: string): string =>
    t
      .normalize("NFKC")
      .toLowerCase()
      // A leading question number or option letter.
      .replace(/^\s*(?:(?:q(?:uestion)?\.?\s*\d{1,3}\s*(?:\([a-z]+\)\s*)*[.):]?)|(?:\d{1,3}\s*(?:\([a-z]+\)\s*)+[.):]?)|(?:\d{1,3}[a-z]?\s*[.):](?=\s)))\s*/, "")
      .replace(/^\s*\(?[a-h]\)\s+/, "")
      // Keep what carries meaning in maths: operators, comparison signs, and a dot between digits.
      .replace(/(\d)\.(?=\d)/g, "$1\u0001")
      .replace(/[^\p{L}\p{N}+\-*/^=<>%\u0001]+/gu, " ")
      .replaceAll("\u0001", ".")
      .replace(/\s*([+\-*/^=<>%])\s*/g, "$1")
      .replace(/\s+/g, " ")
      .trim();
  const body = clean(text);
  const opts = options.map(clean).sort();
  return opts.length === 0 ? body : `${body} | ${opts.join(" | ")}`;
}

/** 53-bit string hash (cyrb53), two 32-bit halves. */
function cyrb(str: string, seed: number): [number, number] {
  let h1 = 0xdeadbeef ^ seed;
  let h2 = 0x41c6ce57 ^ seed;
  for (let i = 0; i < str.length; i++) {
    const ch = str.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return [h1 >>> 0, h2 >>> 0];
}

const hex8 = (n: number): string => n.toString(16).padStart(8, "0");

/** Number-like tokens of the normalised text, in order: "2x+3" gives "2,3". Different numbers make different questions. */
function numberTokens(normalized: string): string {
  return (normalized.match(/\d+(?:\.\d+)?/g) ?? []).join(",");
}

/**
 * 64-bit simhash over the character trigrams of the normalised text, as 16 hex characters. A one-character typo moves
 * only a few trigrams, so a long question stays within 3 bits; a very short one may not, and then it simply does not
 * merge (a missed merge is harmless, a wrong merge is not).
 */
function simhash(normalized: string): string {
  const features: string[] = [];
  for (let i = 0; i + 3 <= normalized.length; i++) features.push(normalized.slice(i, i + 3));
  if (features.length === 0) features.push(normalized);
  const sums = new Array<number>(64).fill(0);
  for (const f of features) {
    const [a, b] = cyrb(f, 7);
    for (let bit = 0; bit < 32; bit++) {
      sums[bit] = (sums[bit] ?? 0) + ((a >>> bit) & 1 ? 1 : -1);
      sums[32 + bit] = (sums[32 + bit] ?? 0) + ((b >>> bit) & 1 ? 1 : -1);
    }
  }
  let hi = 0;
  let lo = 0;
  for (let bit = 0; bit < 32; bit++) {
    if ((sums[bit] ?? 0) > 0) lo |= 1 << bit;
    if ((sums[32 + bit] ?? 0) > 0) hi |= 1 << bit;
  }
  return hex8(hi >>> 0) + hex8(lo >>> 0);
}

export interface Fingerprint {
  /** Equal for equal normalised text (and option set). */
  exact: string;
  simhash: string;
  numberTokens: string;
}

export function fingerprintQuestion(text: string, options: readonly string[] = []): Fingerprint {
  const normalized = normalizeQuestionText(text, options);
  const [a, b] = cyrb(normalized, 1);
  const [c, d] = cyrb(normalized, 2);
  return { exact: `${hex8(a)}${hex8(b)}${hex8(c)}${hex8(d)}${normalized.length.toString(16)}`, simhash: simhash(normalized), numberTokens: numberTokens(normalized) };
}

export interface QuestionPrint extends Fingerprint {
  itemType: PastItemType;
}

const popcount4 = [0, 1, 1, 2, 1, 2, 2, 3, 1, 2, 2, 3, 2, 3, 3, 4];

/** Number of differing bits between two 16-character hex simhashes. */
export function hammingDistance(a: string, b: string): number {
  if (a.length !== b.length) return Number.MAX_SAFE_INTEGER;
  let d = 0;
  for (let i = 0; i < a.length; i++) d += popcount4[parseInt(a[i] ?? "0", 16) ^ parseInt(b[i] ?? "0", 16)] ?? 0;
  return d;
}

export const SIMHASH_MAX_DISTANCE = 3;

/**
 * Whether two prints are the same question: the exact fingerprint matches, or the simhash is within 3 bits AND the
 * numbers in the text are identical AND the item type is the same (so "2x+3" and "2x+5" stay apart, and an OCR typo
 * does not).
 */
export function sameQuestion(a: QuestionPrint, b: QuestionPrint): boolean {
  if (a.exact === b.exact) return true;
  return a.itemType === b.itemType && a.numberTokens === b.numberTokens && hammingDistance(a.simhash, b.simhash) <= SIMHASH_MAX_DISTANCE;
}
