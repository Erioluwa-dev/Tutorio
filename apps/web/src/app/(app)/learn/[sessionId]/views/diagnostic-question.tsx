import type { DiagnosticQuestionView } from "@tutorio/learning";
import { QuestionForm } from "./question-form";
import { ViewFrame } from "./view-frame";

export function DiagnosticQuestion({ view }: { view: DiagnosticQuestionView }) {
  return (
    <ViewFrame view={view}>
      <h2>Question {view.progress.diagnostic?.current ?? 1}</h2>
      <p className="muted">This is a check, not a test. If you do not know, press &ldquo;I don&apos;t know&rdquo; instead of guessing.</p>
      <QuestionForm
        key={view.question.id}
        sessionId={view.sessionId}
        question={view.question}
        allowWorking={false}
      />
    </ViewFrame>
  );
}
