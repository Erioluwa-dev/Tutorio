import type { Curriculum, Question } from "./curriculum";
import type { AttemptOutcome, MasteryState } from "./mastery";

/**
 * Review mode (G-013) checks recall of a concept the student already earned. Three rules keep a review answer
 * honest evidence for the existing mastery rules (G-012) instead of a second, softer path:
 *
 * 1. Fresh variant groups only. A question from a group the student has already seen tests memory of that
 *    wording, not the concept.
 * 2. No transfer items. They are reserved for the learning step that earns PROFICIENT; serving one in a review
 *    would let a single answer count twice, once as a review pass and once as transfer evidence.
 * 3. Hints stop at the nudge. A hint above level 1 makes an answer non-independent, and only independent answers
 *    can pass a review, so the review simply does not offer them.
 */
export const REVIEW_HINT_CAP = 1;
/** Concepts in one review session: enough to be worth opening, short enough to finish. */
export const MAX_REVIEW_ITEMS = 5;

export interface ReviewSelectionInput {
  curriculum: Curriculum;
  conceptId: string;
  seenQuestionIds: readonly string[];
  seenVariantGroups: readonly string[];
  excludedTemplateIds?: readonly string[];
  language?: "python" | "c";
}

const byDifficultyThenId = (a: Question, b: Question): number => a.difficulty - b.difficulty || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

/** The review question for a concept, or null when no fresh non-transfer question is left. Deterministic. */
export function selectReviewQuestion(input: ReviewSelectionInput): Question | null {
  const excluded = input.excludedTemplateIds ?? [];
  return (
    input.curriculum.questions
      .filter(
        (q) =>
          q.concept_ids.includes(input.conceptId) &&
          (input.language === undefined || q.language_tag === undefined || q.language_tag === "neutral" || q.language_tag === input.language) &&
          !q.is_transfer &&
          !input.seenQuestionIds.includes(q.id) &&
          !input.seenVariantGroups.includes(q.variant_group) &&
          !excluded.includes(q.id) &&
          (q.template_id === undefined || !excluded.includes(q.template_id)),
      )
      .sort(byDifficultyThenId)[0] ?? null
  );
}

/** True when a hint of this level may still be shown in a review. */
export const reviewHintAllowed = (level: number): boolean => level >= 1 && level <= REVIEW_HINT_CAP;

/** A review answer can pass a review only when it stayed within the hint cap. */
export const isIndependentReviewAnswer = (maxHintLevel: number): boolean => maxHintLevel <= REVIEW_HINT_CAP;

/**
 * Which due concepts a review session covers: curriculum order (an earlier idea before the ideas built on it),
 * only concepts that have a servable review question, at most `limit`.
 */
export function planReview(
  input: Omit<ReviewSelectionInput, "conceptId"> & { due: readonly string[]; limit?: number },
): string[] {
  const limit = input.limit ?? MAX_REVIEW_ITEMS;
  const due = new Set(input.due);
  return input.curriculum.concepts
    .filter((c) => due.has(c.id) && selectReviewQuestion({ ...input, conceptId: c.id }) !== null)
    .slice(0, limit)
    .map((c) => c.id);
}

export interface ReviewResultInput {
  before: MasteryState;
  after: MasteryState;
  outcome: AttemptOutcome;
  /** Highest hint level used on the review question. */
  maxHintLevel: number;
  /** When the concept is next due, if it still has a schedule. */
  nextReviewAt: string | null;
  now: string;
}

export interface ReviewResult {
  verdict: "passed" | "mastered" | "missed" | "regressed" | "not_counted";
  headline: string;
  detail: string;
}

const DAY_MS = 86_400_000;

function inDays(at: string | null, now: string): string | null {
  if (at === null) return null;
  const days = Math.max(1, Math.round((Date.parse(at) - Date.parse(now)) / DAY_MS));
  return days === 1 ? "tomorrow" : `in about ${String(days)} days`;
}

/** Plain-language result of one reviewed concept; the state change itself is decided by the mastery rules. */
export function describeReviewResult(r: ReviewResultInput): ReviewResult {
  if (r.outcome === "insufficient_evidence") {
    return {
      verdict: "not_counted",
      headline: "Not counted",
      detail: "We could not grade that answer reliably, so nothing changed. The concept stays due.",
    };
  }
  if (r.after === "REGRESSED") {
    return {
      verdict: "regressed",
      headline: "Slipped",
      detail: "This is the second miss in a row, so the concept moves back to needing practice. A short session will rebuild it.",
    };
  }
  if (r.outcome === "correct" && isIndependentReviewAnswer(r.maxHintLevel)) {
    if (r.before !== "MASTERED" && r.after === "MASTERED") {
      return {
        verdict: "mastered",
        headline: "Mastered",
        detail: "You answered without help a week or more after first showing proficiency. That is what mastery means here.",
      };
    }
    const when = inDays(r.nextReviewAt, r.now);
    return {
      verdict: "passed",
      headline: "Remembered",
      detail: when === null ? "You answered without help. The concept stays as it was." : `You answered without help. The next check is ${when}.`,
    };
  }
  if (r.outcome === "correct") {
    return {
      verdict: "missed",
      headline: "Right, but with help",
      detail: "A review only counts when you answer without more than a nudge, so this one is not counted as a pass. The concept stays due.",
    };
  }
  return {
    verdict: "missed",
    headline: r.outcome === "partially_correct" ? "Partly there" : "Not this time",
    detail: "One miss does not lower your level; two in a row would. The concept stays due, and the answer is saved as evidence.",
  };
}
