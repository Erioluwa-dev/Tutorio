import type { MasteryState, SessionStatus } from "@tutorio/core";
import type { FeedbackNextStep, SessionContext } from "./types";

export interface ContextInput {
  status: SessionStatus;
  mode: "learning" | "review";
  courseTitle: string;
  conceptName: string;
  masteryState: MasteryState;
  /** What kind of question is on screen in PRACTICE or TRANSFER. */
  purpose: "practice" | "retry" | "transfer" | null;
  /** Where FEEDBACK leads. */
  feedbackNext: FeedbackNextStep | null;
  /** The prerequisite being revisited in PREREQUISITE_CHECK. */
  prerequisiteName: string | null;
  /** The recommended next step, once the mastery update has one. */
  nextStepName: string | null;
  review: { current: number; total: number } | null;
}

const FEEDBACK_NEXT: Record<FeedbackNextStep, string> = {
  transfer: "A question in a new situation, to see whether the idea carries over.",
  reteach: "Another way to see the idea, then a fresh question.",
  prerequisite_check: "A quick look at an earlier idea that may be getting in the way.",
  mastery_summary: "Your mastery update, with the evidence behind it.",
  review_next: "The next concept in this review.",
  review_summary: "Your review results.",
};

function whyTeaching(state: MasteryState, course: string): string {
  switch (state) {
    case "UNKNOWN":
      return `It is the next idea in ${course}, and nothing you have done so far shows it yet.`;
    case "REGRESSED":
      return "Your recent answers show this has slipped, so we are rebuilding it.";
    default:
      return "Your answers showed there is still something to learn here.";
  }
}

/** Built from session state alone: no model output, so a reload or a second tab shows the same words. */
export function buildSessionContext(i: ContextInput): SessionContext {
  const base = { courseTitle: i.courseTitle, mode: i.mode };
  if (i.mode === "review") {
    const place = i.review === null ? "" : ` ${String(i.review.current)} of ${String(i.review.total)}`;
    const learning = `Remembering ${i.conceptName}`;
    switch (i.status) {
      case "PRACTICE":
        return {
          ...base,
          stage: `Review${place}`,
          learning,
          why: "You earned this a while ago. Answering without help shows it has stuck, and it moves the next check further away.",
          next: "Feedback on this answer, then the next review or your results.",
        };
      case "FEEDBACK":
        return { ...base, stage: "Review feedback", learning, why: "A review answer counts as evidence either way.", next: FEEDBACK_NEXT[i.feedbackNext ?? "review_summary"] };
      case "PAUSED":
        return { ...base, stage: "Paused", learning, why: "Your place in the review is saved.", next: "Resume to carry on with the same question." };
      default:
        return { ...base, stage: "Review results", learning: `Your review of ${i.courseTitle}`, why: "Each answer was recorded and the mastery rules ran on it.", next: "Back to your dashboard, with the next check dates updated." };
    }
  }
  const learning = i.conceptName;
  switch (i.status) {
    case "CREATED":
    case "DIAGNOSTIC":
      return {
        ...base,
        stage: "Checking where to start",
        learning: `Where you stand on ${i.conceptName}`,
        why: "A few questions show what you already know, so the lesson starts in the right place. Not knowing is a fine answer.",
        next: "A short lesson on what is missing, or straight to practice if you already know it.",
      };
    case "TEACHING":
      return { ...base, stage: "Lesson", learning, why: whyTeaching(i.masteryState, i.courseTitle), next: "A practice question. You try first; hints are there if you need them." };
    case "PRACTICE":
    case "TRANSFER":
      if (i.purpose === "transfer" || i.status === "TRANSFER") {
        return {
          ...base,
          stage: "A new situation",
          learning,
          why: "Using the idea somewhere new shows it is understood, not just recognised.",
          next: "Your mastery update.",
        };
      }
      if (i.purpose === "retry") {
        return { ...base, stage: "Try again", learning, why: "A fresh question on the same idea, now that you have seen it another way.", next: "Feedback, then a question in a new situation if this goes well." };
      }
      return { ...base, stage: "Practice", learning, why: "Trying first is how the idea sticks. Hints are there if you get stuck.", next: "Feedback right after you answer." };
    case "FEEDBACK":
      return { ...base, stage: "Feedback", learning, why: "Feedback comes straight after your answer, while it is fresh.", next: FEEDBACK_NEXT[i.feedbackNext ?? "mastery_summary"] };
    case "RETEACH":
      return { ...base, stage: "Another way to see it", learning, why: "Your last answer showed what to fix, so here is the idea from a different angle.", next: "A fresh question to try again." };
    case "PREREQUISITE_CHECK":
      return {
        ...base,
        stage: "Quick check on foundations",
        learning: i.prerequisiteName ?? learning,
        why: `Two misses in a row can mean an earlier idea is shaky. We are checking it before going back to ${i.conceptName}.`,
        next: `A short lesson on ${i.prerequisiteName ?? "the earlier idea"}, then back to ${i.conceptName}.`,
      };
    case "MASTERY_UPDATE":
    case "NEXT_ACTION":
      return {
        ...base,
        stage: "Mastery update",
        learning,
        why: "Your level comes from your answers, not from time spent.",
        next: i.nextStepName === null ? "Choose what to do next." : `Next: ${i.nextStepName}.`,
      };
    case "PAUSED":
      return { ...base, stage: "Paused", learning, why: "Your place is saved.", next: "Resume to carry on exactly where you stopped." };
    case "COMPLETED":
      return { ...base, stage: "Session finished", learning: i.courseTitle, why: "This session has ended and your progress is saved.", next: "See what moved, or go back to your course." };
  }
}
