import type { ReteachView, TeachingView } from "@tutorio/learning";
import { continueAction } from "@/app/actions";
import { RichText } from "../../../_components/rich-text";
import { StepButton } from "../../../_components/step-button";
import { ViewFrame } from "./view-frame";

export function Teaching({ view }: { view: TeachingView }) {
  return (
    <ViewFrame view={view}>
      <RichText text={view.explanation} />
      <StepButton action={continueAction.bind(null, view.sessionId)} label="I'm ready to practice" />
    </ViewFrame>
  );
}

export function Reteach({ view }: { view: ReteachView }) {
  return (
    <ViewFrame view={view}>
      <h2>Another way to see it</h2>
      <RichText text={view.explanation} />
      <StepButton action={continueAction.bind(null, view.sessionId)} label="Try again" />
    </ViewFrame>
  );
}
