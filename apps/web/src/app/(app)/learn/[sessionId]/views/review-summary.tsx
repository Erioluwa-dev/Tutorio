import Link from "next/link";
import type { ReviewSummaryView } from "@tutorio/learning";
import { continueAction } from "@/app/actions";
import { MasteryBadge } from "../../../_components/mastery-badge";
import { StepButton } from "../../../_components/step-button";
import { ViewFrame } from "./view-frame";

const SYMBOL = { passed: "✓", mastered: "★", missed: "–", regressed: "▼", not_counted: "?" } as const;

/** The result of a review session: one line per concept, saying what the answer did to the mastery record. */
export function ReviewSummary({ view }: { view: ReviewSummaryView }) {
  return (
    <ViewFrame view={view}>
      <h2>{view.finished ? "Review finished" : "Review results"}</h2>
      {view.results.length === 0 ? (
        <p>No answers were recorded in this review.</p>
      ) : (
        <ul className="cards">
          {view.results.map((r) => (
            <li key={r.conceptId} className="card">
              <div className="card-row">
                <h3>{r.name}</h3>
                <MasteryBadge state={r.stateAfter} />
              </div>
              <p>
                <strong>
                  <span aria-hidden="true">{SYMBOL[r.result.verdict]}</span> {r.result.headline}
                </strong>
              </p>
              <p>{r.result.detail}</p>
            </li>
          ))}
        </ul>
      )}
      <div className="actions action-bar">
        {view.finished ? (
          <>
            <Link className="btn btn-primary" href="/dashboard">
              Back to your dashboard
            </Link>
            <Link className="btn btn-secondary" href={`/learn/${view.sessionId}/summary`}>
              Session summary
            </Link>
          </>
        ) : (
          <StepButton className="btn btn-primary" action={continueAction.bind(null, view.sessionId)} label="Finish review" pendingLabel="Finishing..." />
        )}
      </div>
    </ViewFrame>
  );
}
