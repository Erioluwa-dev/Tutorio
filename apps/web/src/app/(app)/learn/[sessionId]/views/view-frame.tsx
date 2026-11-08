import Link from "next/link";
import type { ReactNode } from "react";
import type { SessionView } from "@tutorio/learning";
import { pauseAction } from "@/app/actions";
import { MasteryBadge } from "../../../_components/mastery-badge";
import { Breadcrumbs, ProgressMeter } from "../../../_components/page-chrome";
import { StepButton } from "../../../_components/step-button";

function Position({ view }: { view: SessionView }) {
  const { progress } = view;
  if (progress.diagnostic !== null) {
    return (
      <ProgressMeter value={progress.diagnostic.current} max={progress.diagnostic.total} label="Progress through the starting check">
        <span>
          Question {progress.diagnostic.current} of {progress.diagnostic.total}
        </span>
      </ProgressMeter>
    );
  }
  if (progress.review !== null) {
    return (
      <ProgressMeter value={progress.review.current} max={progress.review.total} label="Progress through the review">
        <span>
          Review {progress.review.current} of {progress.review.total}
        </span>
      </ProgressMeter>
    );
  }
  return (
    <div className="context-meta">
      <MasteryBadge state={progress.masteryState} />
      <span className="muted">
        Concept {progress.concept.position} of {progress.concept.total}
      </span>
    </div>
  );
}

/**
 * Chrome shared by every learning screen: breadcrumbs, the context bar that always answers "what am I learning,
 * why, and what comes next", any budget notice, and the pause control. Built from state alone, never agent output.
 */
export function ViewFrame({ view, children }: { view: SessionView; children: ReactNode }) {
  const { context } = view;
  return (
    <>
      <Breadcrumbs
        items={[
          { label: "Dashboard", href: "/dashboard" },
          { label: context.courseTitle, href: `/courses/${view.courseId}` },
          { label: context.mode === "review" ? "Review" : view.conceptName },
        ]}
      />
      <header className="context-bar" aria-labelledby="session-title">
        <p className="stage">{context.stage}</p>
        <h1 id="session-title">{view.conceptName}</h1>
        <dl>
          <dt>Learning</dt>
          <dd>{context.learning}</dd>
          <dt>Why</dt>
          <dd>{context.why}</dd>
          <dt>Next</dt>
          <dd>{context.next}</dd>
        </dl>
        <Position view={view} />
      </header>
      {view.budgetExceeded && (
        <p role="status" className="notice">
          We have reached this session&apos;s limit for personalised help, so some content comes from our standard
          material instead.
        </p>
      )}
      {children}
      <div className="actions no-print">
        {view.allowedActions.includes("pause") && (
          <StepButton secondary action={pauseAction.bind(null, view.sessionId)} label="Pause and come back later" pendingLabel="Pausing..." />
        )}
        <Link className="button secondary" href={`/learn/${view.sessionId}/summary`}>
          Session summary
        </Link>
      </div>
    </>
  );
}
