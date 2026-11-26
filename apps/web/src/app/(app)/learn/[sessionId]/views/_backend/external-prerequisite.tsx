import type { ExternalPrerequisiteView } from "@tutorio/learning";
import { continueAction } from "@/app/actions";
import { StepButton } from "../../../../_components/step-button";
import { StudyButton } from "../../../../semester/[moduleId]/_backend/map-controls";
import { ViewFrame } from "../view-frame";

export function ExternalPrerequisite({ view }: { view: ExternalPrerequisiteView }) {
  const { destination } = view;
  return (
    <ViewFrame view={view}>
      <h2>{destination === null ? "Course prerequisite unavailable" : `${destination.conceptName} in ${destination.moduleCode}`}</h2>
      {destination?.canStart === false && <p>Add {destination.moduleCode} to My semester to study this prerequisite.</p>}
      <div className="actions action-bar">
        {destination?.canStart === true && <StudyButton
          moduleId={destination.moduleId}
          conceptId={destination.conceptId}
          sourceSessionId={view.sessionId}
          title={destination.conceptName}
          label={`Go to ${destination.moduleCode}: ${destination.conceptName} first`}
        />}
        <StepButton
          className={`btn ${destination?.canStart === true ? "btn-secondary" : "btn-primary"}`}
          action={continueAction.bind(null, view.sessionId)}
          label="Continue here anyway"
          pendingLabel="Preparing..."
        />
      </div>
    </ViewFrame>
  );
}
