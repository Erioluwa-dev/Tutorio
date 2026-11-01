import Link from "next/link";
import type { ReactNode } from "react";
import type { SessionView } from "@tutorio/learning";
import { pauseAction } from "@/app/actions";
import { MasteryBadge } from "../../../_components/mastery-badge";
import { StepButton } from "../../../_components/step-button";

const PURPOSE: Record<SessionView["kind"], string> = {
  diagnostic_question: "A quick check to see where you are starting from. There is no penalty for not knowing.",
  teaching: "Here is the idea you need next.",
  practice_question: "Time to try it yourself.",
  feedback: "Here is how that went.",
  reteach: "Let us look at this another way.",
  prerequisite_check: "Something earlier may be getting in the way.",
  mastery_summary: "Here is what your answers show so far.",
  paused: "Your place is saved.",
  completed: "You have worked through every concept.",
};

const STAGE: Record<SessionView["kind"], string> = {
  diagnostic_question: "Checking where to start",
  teaching: "Learn",
  practice_question: "Practice",
  feedback: "Feedback",
  reteach: "Another explanation",
  prerequisite_check: "Quick check on foundations",
  mastery_summary: "Progress",
  paused: "Paused",
  completed: "Complete",
};

/** Header, notices and the pause control shared by every view. */
export function ViewFrame({ view, children }: { view: SessionView; children: ReactNode }) {
  const { progress } = view;
  const diag = progress.diagnostic;
  return (
    <div className="session" data-kind={view.kind}>
      <header className="session-bar">
        <Link href="/dashboard" className="small">← Today</Link>
        <span className="session-stage small">{STAGE[view.kind]}</span>
        <span className="muted small num" aria-label="Concept position">
          Concept {progress.concept.position}/{progress.concept.total}
        </span>
        {view.allowedActions.includes("pause") && (
          <StepButton secondary action={pauseAction.bind(null, view.sessionId)} label="Pause" pendingLabel="Pausing..." />
        )}
      </header>
      <div
        className="session-rail"
        aria-hidden="true"
        style={{ ["--p" as string]: String(diag ? diag.current / diag.total : progress.concept.position / progress.concept.total) }}
      />
      <div className="session-head">
        <h1 className="display">{view.conceptName}</h1>
        <p className="lede">{PURPOSE[view.kind]}</p>
        <p aria-label="Progress" className="small">
          {diag ? (
            <span className="num">Question {diag.current} of {diag.total}</span>
          ) : (
            <MasteryBadge state={progress.masteryState} />
          )}
        </p>
      </div>
      {view.budgetExceeded && (
        <p role="status" className="notice">
          We have reached this session&apos;s limit for personalised help, so some content comes from our standard
          material instead.
        </p>
      )}
      <div className="session-body">{children}</div>
    </div>
  );
}
