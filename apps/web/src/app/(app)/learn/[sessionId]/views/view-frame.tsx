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
  completed: "This session has ended. Your progress is saved.",
};

/** Header, notices and the pause control shared by every view. */
export function ViewFrame({ view, children }: { view: SessionView; children: ReactNode }) {
  const { progress } = view;
  return (
    <>
      <header>
        <p>
          <Link href="/dashboard">Dashboard</Link>
        </p>
        <h1>{view.conceptName}</h1>
        <p>{PURPOSE[view.kind]}</p>
        <p aria-label="Progress">
          {progress.diagnostic ? (
            <>
              Question {progress.diagnostic.current} of {progress.diagnostic.total}
            </>
          ) : (
            <MasteryBadge state={progress.masteryState} />
          )}{" "}
          <span className="muted">
            (concept {progress.concept.position} of {progress.concept.total})
          </span>
        </p>
      </header>
      {view.budgetExceeded && (
        <p role="status" className="notice">
          We have reached this session&apos;s limit for personalised help, so some content comes from our standard
          material instead.
        </p>
      )}
      {children}
      {view.allowedActions.includes("pause") && (
        <p>
          <StepButton secondary action={pauseAction.bind(null, view.sessionId)} label="Pause" pendingLabel="Pausing..." />
        </p>
      )}
    </>
  );
}
