import type { MisconceptionType, Question } from "@tutorio/core";

const NUMERIC = /^[+-]?(\d+\.?\d*|\.\d+)(e[+-]?\d+)?$/;

/** Same normalization as core's deterministic grader, so catalog matching agrees with grading. */
export function normalize(s: string): string {
  return s.trim().replace(/\s+/g, " ").toLowerCase();
}

function equivalent(a: string, b: string): boolean {
  if (NUMERIC.test(a) && NUMERIC.test(b)) {
    const x = Number(a);
    const y = Number(b);
    if (Number.isFinite(x) && Number.isFinite(y)) return x === y;
  }
  return a === b;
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
  if (q.expected_answer === undefined) return [];
  if (q.answer_type === "exact_value") return [q.expected_answer];
  if (q.answer_type === "multiple_choice") {
    const text = q.options?.find((o) => o.id === q.expected_answer)?.text;
    return text === undefined ? [] : [text];
  }
  return [];
}

const escapeRegExp = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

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
  });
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
