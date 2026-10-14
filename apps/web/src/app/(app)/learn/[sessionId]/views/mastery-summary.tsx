import type { AttemptOutcome, MasterySummaryView } from "@tutorio/learning";
import Link from "next/link";
import { continueAction } from "@/app/actions";
import { MasteryBadge } from "../../../_components/mastery-badge";
import { StepButton } from "../../../_components/step-button";
import { ViewFrame } from "./view-frame";

const OUTCOMES: Record<AttemptOutcome, string> = {
  correct: "Correct",
  partially_correct: "Partly correct",
  incorrect: "Not yet correct",
  insufficient_evidence: "Could not be graded",
};

export function MasterySummary({ view }: { view: MasterySummaryView }) {
  const evidence = view.event?.evidence ?? [];
  return (
    <ViewFrame view={view}>
      <h2>
        Where you stand: <MasteryBadge state={view.masteryState} />
      </h2>
      {view.event !== null && view.event.fromState !== view.event.toState && (
        <p>
          This moved from {view.event.fromState.toLowerCase()} to {view.event.toState.toLowerCase()}.
        </p>
      )}
      {evidence.length > 0 && (
        <section aria-labelledby="evidence-heading">
          <h3 id="evidence-heading">What this is based on</h3>
          <ul>
            {evidence.map((e) => (
              <li key={e.attemptId}>
                {OUTCOMES[e.outcome]}; {e.maxHintLevel === 0 ? "no hints" : `hints up to level ${String(e.maxHintLevel)}`};{" "}
                {e.isTransfer ? "new situation: yes" : "new situation: no"}
              </li>
            ))}
          </ul>
        </section>
      )}
      {view.bankExhausted && <p className="notice">You have seen all the practice questions for this concept.</p>}
      <p>
        <Link href={`/courses/${view.courseId}/concepts/${view.conceptId}`}>Study notes for {view.conceptName}</Link>
      </p>
      <section aria-labelledby="next-heading">
        <h3 id="next-heading">Recommended next step</h3>
        <p>
          <strong>{view.nextAction.conceptName}</strong>
        </p>
        <p>{view.nextAction.reason}</p>
      </section>
      <StepButton action={continueAction.bind(null, view.sessionId)} label="Go to the next step" />
    </ViewFrame>
  );
}
