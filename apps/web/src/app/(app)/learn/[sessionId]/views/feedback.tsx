import type { FeedbackNextStep, FeedbackView } from "@tutorio/learning";
import { continueAction } from "@/app/actions";
import { AiNotice } from "../../../_components/ai-notice";
import { ReadAloudButton } from "../../../_components/read-aloud-button";
import { RichText } from "../../../_components/rich-text";
import { StepButton } from "../../../_components/step-button";
import { CheckSheet } from "./check-sheet";
import { HINT_LABELS } from "./hint-text";
import { ReportQuestion } from "./report-question";
import { ViewFrame } from "./view-frame";
import { WorkingSteps, workingOf } from "./working-steps";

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

/** The reward at the moment of the answer: what this answer did to the learner-model strength, in words and numbers. */
function StrengthChange({ change, conceptName }: { change: FeedbackView["strengthChange"]; conceptName: string }) {
  const { before, after } = change;
  if (after === null) return null;
  const delta = before === null ? null : after - before;
  return (
    <p className={delta !== null && delta > 0 ? "strength-change up" : "strength-change"} role="status">
      <span className="muted">{conceptName} strength </span>
      {before !== null && <span>{before}% → </span>}
      <strong>{after}%</strong>
      {delta !== null && delta !== 0 && <span className="delta"> ({delta > 0 ? "+" : ""}{delta})</span>}
      {before === null && <span className="muted"> (first reading)</span>}
    </p>
  );
}

/**
 * Inline feedback straight after an answer: what was right, what went wrong, why, one correction. No answer dumps.
 * The card is tinted by outcome, and the outcome is always in words and a symbol too.
 */
export function Feedback({ view }: { view: FeedbackView }) {
  const outcome = OUTCOME[view.outcome];
  const working = workingOf(view);
  const items: { heading: string; text: string | null }[] = [
    { heading: "What you got right", text: view.whatWasRight },
    { heading: "What went wrong", text: view.whatWasWrong },
    { heading: "Why", text: view.why },
    { heading: "One small correction", text: view.nextCorrection },
  ];
  return (
    <ViewFrame view={view}>
      <h2 className="sr-only">Feedback</h2>
      <div className="question-box feedback-recap">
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
        <CheckSheet check={view.question.check} />
      </div>
      {working !== null && <WorkingSteps steps={working} />}
      <section className={`feedback-card outcome-${view.outcome}`} aria-labelledby="feedback-outcome">
        <div className="feedback-card-head">
          <p className="chips" id="feedback-outcome">
            <span className={`verdict ${view.outcome}`}>
              <span aria-hidden="true">{outcome.symbol}</span> {outcome.label}
            </span>
            {view.misconception !== null && (
              <span className="mixup-chip">
                <span aria-hidden="true">⚠</span> Mix-up spotted
              </span>
            )}
          </p>
          <ReadAloudButton icon label="Read the feedback aloud" texts={[outcome.label, ...items.map((i) => i.text), view.misconception?.description]} />
        </div>
        <StrengthChange change={view.strengthChange} conceptName={view.conceptName} />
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
      </section>
      <AiNotice
        variant={view.gradedByAi ? "grade" : "general"}
        report={{ kind: "feedback", sessionId: view.sessionId, conceptId: view.conceptId }}
      />
      <div className="report-row">
        <ReportQuestion sessionId={view.sessionId} questionId={view.question.id} />
      </div>
      <div className="actions action-bar">
        <StepButton className="btn btn-primary" action={continueAction.bind(null, view.sessionId)} label={NEXT[view.nextStep]} pendingLabel="Loading..." />
      </div>
    </ViewFrame>
  );
}
