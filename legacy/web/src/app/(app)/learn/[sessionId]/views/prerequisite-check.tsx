import type { PrerequisiteCheckView } from "@tutorio/learning";
import { continueAction } from "@/app/actions";
import { MasteryBadge } from "../../../_components/mastery-badge";
import { StepButton } from "../../../_components/step-button";
import { ViewFrame } from "./view-frame";

export function PrerequisiteCheck({ view }: { view: PrerequisiteCheckView }) {
  return (
    <ViewFrame view={view}>
      <h2>Quick check on foundations: {view.prerequisite.name}</h2>
      <p>
        Your level there so far: <MasteryBadge state={view.prerequisite.masteryState} />
      </p>
      {view.reason !== "" && <p>{view.reason}</p>}
      <div className="actions action-bar">
        <StepButton className="btn btn-primary" action={continueAction.bind(null, view.sessionId)} label={`Review ${view.prerequisite.name}`} pendingLabel="Preparing..." />
      </div>
    </ViewFrame>
  );
}
