import { compareAnswer, type MisconceptionType, type Question } from "@tutorio/core";

/** Same normalization as core's deterministic grader, so catalog matching agrees with grading. */
export function normalize(s: string): string {
  return s.trim().replace(/\s+/g, " ").toLowerCase();
}

function equivalent(a: string, b: string): boolean {
  return compareAnswer(a, b);
}

/** Indicators look like "<questionId>: <value>"; the value is an MC option id or an exact answer. */
export function matchMisconception(
  question: Question,
  response: string,
  catalog: readonly MisconceptionType[],
): MisconceptionType | null {
  const given = normalize(response);
  for (const m of catalog) {
    if (!question.concept_ids.includes(m.concept_id)) continue;
    for (const indicator of m.indicators) {
      const sep = indicator.indexOf(": ");
      if (sep < 0 || indicator.slice(0, sep).trim() !== question.id) continue;
      if (equivalent(normalize(indicator.slice(sep + 2)), given)) return m;
    }
  }
  return null;
}

/** Answer strings a hint below the full-solution level must not contain. */
function protectedAnswers(q: Question): string[] {
  if (q.answer_type === "free_text") {
    return [
      ...(q.expected_answer === undefined ? [] : [q.expected_answer]),
      ...(q.rubric?.must_include.map((criterion) => criterion.description) ?? []),
    ];
  }
  if (q.expected_answer === undefined) return [];
  if (q.answer_type === "exact_value") return [q.expected_answer];
  const text = q.options?.find((o) => o.id === q.expected_answer)?.text;
  return text === undefined ? [] : [text];
}

const escapeRegExp = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

const NUMBER_WORDS: Record<string, number> = {
  zero: 0, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10,
  eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17,
  eighteen: 18, nineteen: 19, twenty: 20, thirty: 30, forty: 40, fifty: 50, sixty: 60,
  seventy: 70, eighty: 80, ninety: 90, hundred: 100,
};

function wholeWord(haystack: string, word: string): boolean {
  return new RegExp(`(^|[^a-z0-9_])${escapeRegExp(word)}($|[^a-z0-9_])`).test(haystack);
}

function numericAnswerLeaks(haystack: string, answer: string): boolean {
  if (answer.includes("\n")) return false;
  const values = [...new Set((answer.match(/-?\d+(?:\.\d+)?/g) ?? []).map(Number).filter(Number.isFinite))];
  for (const value of values) {
    if (Object.entries(NUMBER_WORDS).some(([word, n]) => n === value && wholeWord(haystack, word))) return true;
    const hyphenated = haystack.match(/[a-z]+-[a-z]+/g) ?? [];
    if (hyphenated.some((compound) => {
      const [a, b] = compound.split("-");
      return a !== undefined && b !== undefined && NUMBER_WORDS[a] !== undefined && NUMBER_WORDS[b] !== undefined && NUMBER_WORDS[a] + NUMBER_WORDS[b] === value;
    })) return true;

    const num = "(-?\\d+(?:\\.\\d+)?|[a-z]+)";
    const ranges = [
      new RegExp(`between\\s+${num}\\s+and\\s+${num}`, "g"),
      new RegExp(`more than\\s+${num}\\s+and less than\\s+${num}`, "g"),
      new RegExp(`less than\\s+${num}\\s+and more than\\s+${num}`, "g"),
      new RegExp(`from\\s+${num}\\s+to\\s+${num}`, "g"),
      new RegExp(`\\b${num}\\s+to\\s+${num}\\b`, "g"),
    ];
    for (const range of ranges) {
      for (const match of haystack.matchAll(range)) {
        const bounds = match.slice(1).map((token) => /^-?\d/.test(token) ? Number(token) : NUMBER_WORDS[token]).filter((n) => n !== undefined);
        if (bounds.length < 2) continue;
        const [a, b] = bounds;
        if (a !== undefined && b !== undefined && Math.min(a, b) <= value && value <= Math.max(a, b) && Math.abs(b - a) <= 10) return true;
      }
    }
  }
  return false;
}

/**
 * Short answers (most exact answers are single digits) are matched as whole tokens, so "5" is caught
 * in "the answer is 5" but not inside "15". A false positive only swaps in the authored or generic hint.
 */
export function leaksAnswer(q: Question, hint: string): boolean {
  const haystack = normalize(hint);
  return protectedAnswers(q).some((a) => {
    const needle = normalize(a);
    if (needle === "") return false;
    if (needle.length > 3) return haystack.includes(needle);
    return new RegExp(`(^|[^a-z0-9_])${escapeRegExp(needle)}($|[^a-z0-9_])`).test(haystack);
  }) || protectedAnswers(q).some((answer) => numericAnswerLeaks(haystack, answer));
}

const GENERIC_HINTS: Record<number, string> = {
  1: "Re-read the question slowly and decide exactly what it is asking you to find.",
  2: "Work through it one step at a time and write down what changes at each step.",
  3: "Compare your reasoning with the key idea of this concept and look for the step where they differ.",
  4: "Write out every intermediate result in order; the final step should only combine the results before it.",
};

export const genericHint = (level: number): string =>
  GENERIC_HINTS[Math.min(Math.max(level, 1), 4)] ?? "Re-read the question and take it one step at a time.";

/** Deterministic full solution used when the Teacher is unavailable at level 5. */
export function revealedSolution(q: Question): string | null {
  if (q.expected_answer === undefined) return null;
  if (q.answer_type === "multiple_choice") {
    const text = q.options?.find((o) => o.id === q.expected_answer)?.text;
    return `The correct choice is ${q.expected_answer}${text === undefined ? "" : `: ${text}`}.`;
  }
  if (q.answer_type === "exact_value") return `The expected answer is ${q.expected_answer}.`;
  return null;
}
