import type { FeedbackNextStep, FeedbackView } from "@tutorio/learning";
import { continueAction } from "@/app/actions";
import { ReadAloudButton } from "../../../_components/read-aloud-button";
import { RichText } from "../../../_components/rich-text";
import { StepButton } from "../../../_components/step-button";
import { ViewFrame } from "./view-frame";

const OUTCOME = { correct: "Correct", partially_correct: "Partly correct", incorrect: "Not quite" } as const;

const NEXT: Record<FeedbackNextStep, string> = {
  reteach: "See another explanation",
  transfer: "Try a new situation",
  prerequisite_check: "Check an earlier idea",
  mastery_summary: "See my progress",
};

export function Feedback({ view }: { view: FeedbackView }) {
  const items: { heading: string; text: string | null }[] = [
    { heading: "What you got right", text: view.whatWasRight },
    { heading: "What went wrong", text: view.whatWasWrong },
    { heading: "Why", text: view.why },
    { heading: "One small correction", text: view.nextCorrection },
  ];
  return (
    <ViewFrame view={view}>
      <h2>{OUTCOME[view.outcome]}</h2>
      <ReadAloudButton
        texts={[OUTCOME[view.outcome], ...items.map((i) => i.text), view.misconception?.description]}
      />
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
      <StepButton action={continueAction.bind(null, view.sessionId)} label={NEXT[view.nextStep]} />
    </ViewFrame>
  );
}
