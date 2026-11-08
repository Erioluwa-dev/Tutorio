import { REVIEW_INTERVAL_DAYS, type MasteryAttempt, type MasteryState } from "./mastery";

/** How a concept's recorded attempts add up, in the terms the mastery rules use. Only attempts that count are included. */
export interface EvidenceSummary {
  counted: number;
  /** Correct with at most the first (nudge) hint. */
  independentCorrect: number;
  /** Correct, but only after a bigger hint. */
  helpedCorrect: number;
  /** Independent correct answers to transfer questions. */
  transferCorrect: number;
  partial: number;
  incorrect: number;
  /** The full solution (hint 5) was viewed on some attempt. */
  solutionViewed: boolean;
}

const counts = (a: MasteryAttempt): boolean => a.outcome !== "insufficient_evidence" && a.verification_tier !== "unverified";
const independent = (a: MasteryAttempt): boolean => a.max_hint_level <= 1;

export function summarizeEvidence(attempts: readonly MasteryAttempt[]): EvidenceSummary {
  const counted = attempts.filter(counts);
  const correct = counted.filter((a) => a.outcome === "correct");
  return {
    counted: counted.length,
    independentCorrect: correct.filter(independent).length,
    helpedCorrect: correct.filter((a) => !independent(a)).length,
    transferCorrect: correct.filter((a) => independent(a) && a.is_transfer).length,
    partial: counted.filter((a) => a.outcome === "partially_correct").length,
    incorrect: counted.filter((a) => a.outcome === "incorrect").length,
    solutionViewed: counted.some((a) => a.max_hint_level >= 5),
  };
}

const plural = (n: number, one: string, many: string): string => `${String(n)} ${n === 1 ? one : many}`;

/** One line for a screen, for example "2 correct without hints, 1 correct with hints, 1 not yet correct". */
export function evidenceSentence(s: EvidenceSummary): string {
  if (s.counted === 0) return "No answers counted yet.";
  const parts: string[] = [];
  if (s.independentCorrect > 0) parts.push(`${plural(s.independentCorrect, "correct answer", "correct answers")} without hints`);
  if (s.helpedCorrect > 0) parts.push(`${plural(s.helpedCorrect, "correct answer", "correct answers")} with hints`);
  if (s.partial > 0) parts.push(`${plural(s.partial, "partly correct answer", "partly correct answers")}`);
  if (s.incorrect > 0) parts.push(`${plural(s.incorrect, "answer", "answers")} not yet correct`);
  return `${parts.join(", ")}.`;
}

export interface GapInput {
  state: MasteryState;
  attempts: readonly MasteryAttempt[];
  /** When a PROFICIENT or MASTERED concept is next due, from the review schedule. */
  nextReviewAt?: string | null;
}

const DAY_MS = 86_400_000;

/**
 * What is still missing, in plain language, as a checklist the student can act on. Mirrors the mastery rules
 * without deciding anything: the rules in `computeMastery` stay the only thing that changes a state.
 */
export function remainingGaps(input: GapInput): string[] {
  const counted = input.attempts.filter(counts);
  const independentCorrect = counted.filter((a) => a.outcome === "correct" && independent(a));
  const gaps: string[] = [];
  const solutionLock = counted.findLastIndex((a) => a.max_hint_level >= 5);
  if (solutionLock >= 0 && !counted.slice(solutionLock + 1).some((a) => a.outcome === "correct" && independent(a))) {
    gaps.push("You viewed the full solution, so progress is paused until you answer correctly without hints.");
  }
  switch (input.state) {
    case "UNKNOWN":
      gaps.push("Not started: a short check or lesson comes first.");
      break;
    case "INTRODUCED":
    case "DEVELOPING": {
      if (independentCorrect.length === 0) gaps.push("A correct answer without hints (a nudge is fine).");
      if (!independentCorrect.some((a) => a.is_transfer)) gaps.push("A correct answer to a question in a new situation, without hints.");
      const transfer = independentCorrect.find((a) => a.is_transfer);
      if (transfer !== undefined && !independentCorrect.some((a) => a.variant_group !== transfer.variant_group)) {
        gaps.push("A second correct answer, without hints, on a different kind of question.");
      }
      break;
    }
    case "PROFICIENT": {
      const due = input.nextReviewAt ?? null;
      gaps.push(
        due === null
          ? `A correct answer without hints at least ${String(REVIEW_INTERVAL_DAYS[0])} days after you became proficient.`
          : `A correct answer without hints in a review, due ${due.slice(0, 10)} (${String(REVIEW_INTERVAL_DAYS[0])} days after you became proficient).`,
      );
      break;
    }
    case "MASTERED":
      if (input.nextReviewAt != null) gaps.push(`Nothing for now. A later review is scheduled for ${input.nextReviewAt.slice(0, 10)}.`);
      break;
    case "REGRESSED":
      gaps.push("Two correct answers without hints since the slip, one of them in a new situation.");
      break;
  }
  return gaps;
}

/** Whole days from `now` until `at`, rounded up; negative when already past. */
export function daysUntil(at: string, now: string): number {
  return Math.ceil((Date.parse(at) - Date.parse(now)) / DAY_MS);
}
