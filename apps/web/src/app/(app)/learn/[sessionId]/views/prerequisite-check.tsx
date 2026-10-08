import type { PrerequisiteCheckView } from "@tutorio/learning";
import { continueAction } from "@/app/actions";
import { MasteryBadge } from "../../../_components/mastery-badge";
import { StepButton } from "../../../_components/step-button";
import { ViewFrame } from "./view-frame";

export function PrerequisiteCheck({ view }: { view: PrerequisiteCheckView }) {
  return (
    <ViewFrame view={view}>
      <h2>Let us revisit {view.prerequisite.name}</h2>
      <p>
        Your current level there: <MasteryBadge state={view.prerequisite.masteryState} />
      </p>
      <p>{view.reason}</p>
      <StepButton action={continueAction.bind(null, view.sessionId)} label="Continue" />
    </ViewFrame>
  );
}
