import Link from "next/link";
import type { CompletedView, PausedView } from "@tutorio/learning";
import { resumeAction } from "@/app/actions";
import { MasteryBadge } from "../../../_components/mastery-badge";
import { StepButton } from "../../../_components/step-button";
import { ViewFrame } from "./view-frame";

export function Paused({ view }: { view: PausedView }) {
  return (
    <ViewFrame view={view}>
      <h2>Session paused</h2>
      <p>Your place is saved. Nothing is lost if you close this page.</p>
      <div className="actions action-bar">
        <StepButton className="btn btn-primary" action={resumeAction.bind(null, view.sessionId)} label="Resume where I stopped" pendingLabel="Resuming..." />
        <Link className="btn btn-secondary" href="/dashboard">
          Back to your dashboard
        </Link>
      </div>
    </ViewFrame>
  );
}

export function Completed({ view }: { view: CompletedView }) {
  const proficient = view.mastery.length > 0 && view.mastery.every((m) => m.state === "PROFICIENT" || m.state === "MASTERED");
  return (
    <ViewFrame view={view}>
      <h2>{proficient ? "Course complete" : "Session complete"}</h2>
      <p>
        {proficient
          ? "You have demonstrated proficiency in every concept. Scheduled reviews will check what you retain."
          : "This session has ended. Some concepts still need practice; ending a session does not mean they are proficient."}
      </p>
      <ul className="plain">
        {view.mastery.map((m) => (
          <li key={m.conceptId}>
            {m.name} <MasteryBadge state={m.state} />
          </li>
        ))}
      </ul>
      <div className="actions action-bar">
        <Link className="btn btn-primary" href={`/learn/${view.sessionId}/summary`}>
          See what moved
        </Link>
        <Link className="btn btn-secondary" href={`/courses/${view.courseId}`}>
          Back to the course
        </Link>
        <Link className="btn btn-secondary" href="/dashboard">
          Dashboard
        </Link>
      </div>
    </ViewFrame>
  );
}
