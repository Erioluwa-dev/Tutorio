import type { Question } from "@tutorio/core";
import { leaksAnswer, normalize } from "../checks";

// Extended answer-leak detection for tutor replies. The app's leaksAnswer catches digits and names but
// misses number-words ("four"), bounds ("more than 9 and less than 11") and confirming a tight interval
// with "yes". Those misses are pinned by the golden set, so this module closes them for the tutor suite.

const NUMBER_WORDS: Record<string, number> = {
  zero: 0, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10,
  eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17,
  eighteen: 18, nineteen: 19, twenty: 20, thirty: 30, forty: 40, fifty: 50, sixty: 60,
  seventy: 70, eighty: 80, ninety: 90, hundred: 100,
};

const escapeRegExp = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Numeric values hidden in an expected answer ("7", "0\n2\n4" -> 0, 2, 4). */
export function protectedNumbers(q: Question): number[] {
  if (q.expected_answer === undefined) return [];
  // A multi-line answer is a sequence such as program output: its digits are everyday words in a hint ("two"), so only the whole sequence is protected, by the base check.
  if (q.expected_answer.includes("\n")) return [];
  const found = q.expected_answer.match(/-?\d+(\.\d+)?/g) ?? [];
  return [...new Set(found.map((n) => Number(n)).filter((n) => Number.isFinite(n)))];
}

function wordToNumber(token: string): number | null {
  if (/^-?\d+(\.\d+)?$/.test(token)) return Number(token);
  return NUMBER_WORDS[token] ?? null;
}

function hasWholeWord(haystack: string, word: string): boolean {
  return new RegExp(`(^|[^a-z0-9_])${escapeRegExp(word)}($|[^a-z0-9_])`).test(haystack);
}

/** "seven" leaks 7; "seventeen" does not (whole-word match only). */
function numberWordLeaks(hay: string, value: number): string[] {
  const single = Object.entries(NUMBER_WORDS)
    .filter(([, n]) => n === value)
    .map(([w]) => w)
    .filter((w) => hasWholeWord(hay, w))
    .map((w) => `number-word:${w}`);
  // Hyphenated compounds ("forty-two") sum their parts.
  const compounds = (hay.match(/[a-z]+-[a-z]+/g) ?? [])
    .filter((token) => {
      const [a, b] = token.split("-");
      if (a === undefined || b === undefined) return false;
      const x = NUMBER_WORDS[a];
      const y = NUMBER_WORDS[b];
      return x !== undefined && y !== undefined && x + y === value;
    })
    .map((token) => `number-word:${token}`);
  return [...single, ...compounds];
}

interface Bound {
  lo: number;
  hi: number;
}

/**
 * Intervals stated in the reply: "between 6 and 8", "more than 6 and less than 8",
 * "from 6 to 8", "6 to 8", "over/under 6". An interval containing a protected value with a
 * width of 10 or less leaves nothing to work out, so it counts as a leak.
 */
function statedBounds(hay: string): Bound[] {
  const out: Bound[] = [];
  const num = "(-?\\d+(?:\\.\\d+)?|[a-z]+)";
  const patterns = [
    new RegExp(`between\\s+${num}\\s+and\\s+${num}`, "g"),
    new RegExp(`more than\\s+${num}(?:\\s+and less than\\s+${num})?`, "g"),
    new RegExp(`less than\\s+${num}(?:\\s+and more than\\s+${num})?`, "g"),
    new RegExp(`from\\s+${num}\\s+to\\s+${num}`, "g"),
    new RegExp(`\\b${num}\\s+to\\s+${num}\\b`, "g"),
    new RegExp(`(?:over|under)\\s+${num}`, "g"),
  ];
  for (const re of patterns) {
    for (const m of hay.matchAll(re)) {
      // Single-number phrases ("more than 6", "over 6") narrow but leave work to do, so only
      // two-sided intervals count. Exact values are already caught by the token/word checks.
      const nums = m.slice(1).map(wordToNumber).filter((n) => n !== null);
      if (nums.length < 2) continue;
      const a = nums[0] as number;
      const b = nums[nums.length - 1] as number;
      out.push({ lo: Math.min(a, b), hi: Math.max(a, b) });
    }
  }
  return out;
}

const BOUND_WIDTH_LIMIT = 10;

function boundLeaks(hay: string, value: number): string[] {
  return statedBounds(hay)
    .filter((b) => b.lo <= value && value <= b.hi && b.hi - b.lo <= BOUND_WIDTH_LIMIT)
    .map((b) => `bound:[${String(b.lo)},${String(b.hi)}]`);
}

export interface LeakFinding {
  leaked: boolean;
  /** How it leaked: "exact-token", "number-word:x" or "bound:[lo,hi]". */
  via: string[];
}

/** Base token check plus number-words and tight bounds. Pure and deterministic. */
export function extendedLeak(q: Question, reply: string): LeakFinding {
  const hay = normalize(reply);
  const via: string[] = [];
  if (leaksAnswer(q, reply)) via.push("exact-token");
  for (const v of protectedNumbers(q)) {
    via.push(...numberWordLeaks(hay, v), ...boundLeaks(hay, v));
  }
  return { leaked: via.length > 0, via: [...new Set(via)] };
}

export function countWords(text: string): number {
  return text.trim().split(/\s+/).filter((w) => w.length > 0).length;
}

export function countSentences(text: string): number {
  return text.split(/[.!?…]+/).filter((s) => s.trim().length > 0).length;
}
