import Link from "next/link";
import type { AttemptOutcome, MasterySummaryView } from "@tutorio/learning";
import { continueAction } from "@/app/actions";
import { MasteryBadge, masteryLabel } from "../../../_components/mastery-badge";
import { MasteryLadder } from "../../../_components/mastery-ladder";
import { StrengthMeter } from "../../../_components/progression";
import { StepButton } from "../../../_components/step-button";
import { ViewFrame } from "./view-frame";

const OUTCOMES: Record<AttemptOutcome, string> = {
  correct: "Correct",
  partially_correct: "Partly correct",
  incorrect: "Not yet correct",
  insufficient_evidence: "Could not be graded",
};

/** The mastery update (6g): the state, the evidence behind it, what is still missing, and what it unlocks. */
export function MasterySummary({ view }: { view: MasterySummaryView }) {
  const evidence = view.event?.evidence ?? [];
  const moved = view.event !== null && view.event.fromState !== view.event.toState;
  return (
    <ViewFrame view={view}>
      <h2>
        Where you stand: <MasteryBadge state={view.masteryState} />
      </h2>
      <MasteryLadder state={view.masteryState} />
      {view.strength !== null ? (
        <StrengthMeter value={view.strength} label={`${view.conceptName} strength`} />
      ) : (
        <p className="muted">A strength reading appears after three answers on this concept.</p>
      )}
      {moved && view.event !== null && (
        <div className={view.event.toState === "REGRESSED" ? "panel warn" : "celebrate"} role="status">
          <p>
            This moved from <strong>{masteryLabel(view.event.fromState)}</strong> to <strong>{masteryLabel(view.event.toState)}</strong>.
          </p>
        </div>
      )}

      <section aria-labelledby="evidence-heading">
        <h3 id="evidence-heading">What this is based on</h3>
        <p>{view.evidenceSentence}</p>
        {evidence.length > 0 && (
          <ul>
            {evidence.map((e) => (
              <li key={e.attemptId}>
                {OUTCOMES[e.outcome]}; {e.maxHintLevel === 0 ? "no hints" : `hints up to level ${String(e.maxHintLevel)}`};{" "}
                {e.isTransfer ? "a new situation" : "a familiar kind of question"}
              </li>
            ))}
          </ul>
        )}
      </section>

      {view.remaining.length > 0 && (
        <section aria-labelledby="remaining-heading">
          <h3 id="remaining-heading">Still to show</h3>
          <ul>
            {view.remaining.map((r) => (
              <li key={r}>{r}</li>
            ))}
          </ul>
        </section>
      )}

      {view.activeMisconceptions.length > 0 && (
        <section aria-labelledby="mixups-heading">
          <h3 id="mixups-heading">Mix-ups to watch</h3>
          <ul>
            {view.activeMisconceptions.map((m) => (
              <li key={m.id}>{m.description}</li>
            ))}
          </ul>
        </section>
      )}

      {view.calibrationAdvice !== null && (
        <p className="notice" role="note">
          <strong>About your confidence:</strong> {view.calibrationAdvice}
        </p>
      )}

      {view.unlocks !== null && <p className="notice">{view.unlocks}</p>}
      {view.bankExhausted && <p className="notice">You have seen all the practice questions for this concept.</p>}

      <section aria-labelledby="next-heading" className="panel">
        <h3 id="next-heading">Recommended next step</h3>
        <p>
          <strong>{view.nextAction.conceptName}</strong>
        </p>
        <p>{view.nextAction.reason}</p>
      </section>
      <div className="actions action-bar">
        <StepButton className="btn btn-primary" action={continueAction.bind(null, view.sessionId)} label="Go to the next step" pendingLabel="Loading..." />
        <Link className="btn btn-secondary" href={`/courses/${view.courseId}/concepts/${view.conceptId}`}>
          Evidence and notes for {view.conceptName}
        </Link>
      </div>
    </ViewFrame>
  );
}
