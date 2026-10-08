import type { DiagnosticQuestionView } from "@tutorio/learning";
import { QuestionForm } from "./question-form";
import { ViewFrame } from "./view-frame";

export function DiagnosticQuestion({ view }: { view: DiagnosticQuestionView }) {
  return (
    <ViewFrame view={view}>
      <QuestionForm
        key={view.question.id}
        sessionId={view.sessionId}
        question={view.question}
        canHint={view.allowedActions.includes("request_hint")}
      />
    </ViewFrame>
  );
}
