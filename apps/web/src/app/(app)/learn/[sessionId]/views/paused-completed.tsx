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
      <StepButton action={resumeAction.bind(null, view.sessionId)} label="Resume" pendingLabel="Resuming..." />
      <p>
        <Link href="/dashboard">Back to your dashboard</Link>
      </p>
    </ViewFrame>
  );
}

export function Completed({ view }: { view: CompletedView }) {
  return (
    <ViewFrame view={view}>
      <h2>Course complete</h2>
      <ul className="plain">
        {view.mastery.map((m) => (
          <li key={m.conceptId}>
            {m.name} <MasteryBadge state={m.state} />
          </li>
        ))}
      </ul>
      <Link href="/dashboard">Back to your dashboard</Link>
    </ViewFrame>
  );
}
