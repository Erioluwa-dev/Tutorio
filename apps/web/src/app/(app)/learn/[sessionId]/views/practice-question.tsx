import type { PracticeQuestionView } from "@tutorio/learning";
import { continueAction } from "@/app/actions";
import { StepButton } from "../../../_components/step-button";
import { Hints, QuestionForm } from "./question-form";
import { ViewFrame } from "./view-frame";

const PHASES: Record<PracticeQuestionView["phase"], string> = {
  practice: "Practice",
  retry: "Try again",
  transfer: "A new situation",
  review: "Review question",
};

export function PracticeQuestion({ view }: { view: PracticeQuestionView }) {
  const hints = view.allowedActions.includes("request_hint");
  return (
    <ViewFrame view={view} rail={hints ? <Hints key={view.question.id} sessionId={view.sessionId} question={view.question} /> : undefined}>
      <h2>{PHASES[view.phase]}</h2>
      {view.ungradedNotice !== null && (
        <div className="panel warn" role="status">
          <p>{view.ungradedNotice}</p>
          {view.allowedActions.includes("continue") && (
            <StepButton className="btn btn-secondary btn-sm" action={continueAction.bind(null, view.sessionId)} label="Continue with another question" pendingLabel="Continuing..." />
          )}
        </div>
      )}
      <QuestionForm
        key={view.question.id}
        sessionId={view.sessionId}
        question={view.question}
        hintsInRail={hints}
      />
    </ViewFrame>
  );
}
