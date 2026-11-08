import type { PracticeQuestionView } from "@tutorio/learning";
import { continueAction } from "@/app/actions";
import { StepButton } from "../../../_components/step-button";
import { QuestionForm } from "./question-form";
import { ViewFrame } from "./view-frame";

const PHASES: Record<PracticeQuestionView["phase"], string> = {
  practice: "Practice",
  retry: "Try again",
  transfer: "A new situation",
  review: "Review question",
};

export function PracticeQuestion({ view }: { view: PracticeQuestionView }) {
  return (
    <ViewFrame view={view}>
      <h2>{PHASES[view.phase]}</h2>
      {view.ungradedNotice !== null && (
        <div className="panel warn" role="status">
          <p>{view.ungradedNotice}</p>
          {view.allowedActions.includes("continue") && (
            <StepButton action={continueAction.bind(null, view.sessionId)} label="Continue with another question" pendingLabel="Continuing..." />
          )}
        </div>
      )}
      <QuestionForm
        key={view.question.id}
        sessionId={view.sessionId}
        question={view.question}
        canHint={view.allowedActions.includes("request_hint")}
      />
    </ViewFrame>
  );
}
