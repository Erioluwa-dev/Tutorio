import type { FeedbackNextStep, FeedbackView } from "@tutorio/learning";
import { continueAction } from "@/app/actions";
import { ReadAloudButton } from "../../../_components/read-aloud-button";
import { RichText } from "../../../_components/rich-text";
import { StepButton } from "../../../_components/step-button";
import { HINT_LABELS } from "./question-form";
import { ReportQuestion } from "./report-question";
import { ViewFrame } from "./view-frame";

const OUTCOME = {
  correct: { label: "Correct", symbol: "✓" },
  partially_correct: { label: "Partly correct", symbol: "~" },
  incorrect: { label: "Not quite", symbol: "✗" },
} as const;

const NEXT: Record<FeedbackNextStep, string> = {
  reteach: "See another explanation",
  transfer: "Try a new situation",
  prerequisite_check: "Check an earlier idea",
  mastery_summary: "See my progress",
  review_next: "Next review question",
  review_summary: "See my review results",
};

/** Inline feedback straight after an answer: what was right, what went wrong, why, one correction. No answer dumps. */
export function Feedback({ view }: { view: FeedbackView }) {
  const outcome = OUTCOME[view.outcome];
  const items: { heading: string; text: string | null }[] = [
    { heading: "What you got right", text: view.whatWasRight },
    { heading: "What went wrong", text: view.whatWasWrong },
    { heading: "Why", text: view.why },
    { heading: "One small correction", text: view.nextCorrection },
  ];
  return (
    <ViewFrame view={view}>
      <h2>Feedback</h2>
      <p>
        <span className={`verdict ${view.outcome}`}>
          <span aria-hidden="true">{outcome.symbol}</span> {outcome.label}
        </span>
      </p>
      <div className="question-box">
        <RichText text={view.question.prompt} />
        {view.yourAnswer !== null && (
          <div className="answer-echo">
            <strong>Your answer:</strong> {view.yourAnswer}
          </div>
        )}
        <p className="muted">
          {view.hintLevelUsed === 0
            ? "No hints used."
            : `Hints used: up to level ${String(view.hintLevelUsed)} (${HINT_LABELS[view.hintLevelUsed] ?? "hint"}).`}
        </p>
      </div>
      <ReadAloudButton texts={[outcome.label, ...items.map((i) => i.text), view.misconception?.description]} />
      {items.map(
        (item) =>
          item.text !== null && (
            <section key={item.heading}>
              <h3>{item.heading}</h3>
              <RichText text={item.text} />
            </section>
          ),
      )}
      {view.misconception !== null && (
        <section>
          <h3>A common mix-up</h3>
          <p>{view.misconception.description}</p>
        </section>
      )}
      <div className="actions">
        <StepButton action={continueAction.bind(null, view.sessionId)} label={NEXT[view.nextStep]} pendingLabel="Loading..." />
      </div>
      <ReportQuestion sessionId={view.sessionId} questionId={view.question.id} />
    </ViewFrame>
  );
}
