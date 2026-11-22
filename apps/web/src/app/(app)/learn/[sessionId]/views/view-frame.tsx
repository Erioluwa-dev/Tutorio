import Link from "next/link";
import type { ReactNode } from "react";
import type { SessionView } from "@tutorio/learning";
import { pauseAction } from "@/app/actions";
import { MasteryBadge } from "../../../_components/mastery-badge";
import { ProgressMeter } from "../../../_components/page-chrome";
import { StepButton } from "../../../_components/step-button";
import { TutorChat } from "./tutor-chat";
import { SessionMenu } from "./session-menu";
import { WhyThis } from "./why-this";

// Steps with a concept on screen and nothing being graded; the service enforces the same rule.
const TUTOR_VIEWS = new Set<SessionView["kind"]>(["teaching", "practice_question", "feedback", "reteach", "prerequisite_check"]);

const tutorKey = (view: SessionView): string => [view.kind, view.conceptName, "question" in view ? view.question.id : ""].join(":");

function Position({ view }: { view: SessionView }) {
  const { progress } = view;
  if (progress.diagnostic !== null) {
    return (
      <div className="session-progress">
        <ProgressMeter value={progress.diagnostic.current} max={progress.diagnostic.total} label="Progress through the starting check" />
        <span>
          Question {progress.diagnostic.current} of {progress.diagnostic.total}
        </span>
      </div>
    );
  }
  if (progress.review !== null) {
    return (
      <div className="session-progress">
        <ProgressMeter value={progress.review.current} max={progress.review.total} label="Progress through the review" />
        <span>
          Review {progress.review.current} of {progress.review.total}
        </span>
      </div>
    );
  }
  return (
    <div className="session-progress">
      <MasteryBadge state={progress.masteryState} />
      <span>
        Concept {progress.concept.position} of {progress.concept.total}
      </span>
    </div>
  );
}

/**
 * Chrome shared by every learning screen, built from state alone, never agent output.
 * Top bar: where you are, the stage, progress, and an overflow menu for leaving. Stage: the one thing to do now.
 * Rail (beside the stage on desktop, under it on mobile): why this step, step-specific help, and the tutor.
 */
export function ViewFrame({ view, children, rail }: { view: SessionView; children: ReactNode; rail?: ReactNode }) {
  const { context } = view;
  const showTutor = TUTOR_VIEWS.has(view.kind) && context.mode !== "review";
  return (
    <div className="session-shell">
      <header className="session-top" aria-labelledby="session-title">
        <div className="session-top-row">
          <div className="session-where">
            <Link href={`/courses/${view.courseId}`}>
              <span aria-hidden="true">← </span>
              {context.courseTitle}
            </Link>
            <h1 id="session-title">{context.mode === "review" ? "Review" : view.conceptName}</h1>
          </div>
          <span className="stage-pill">{context.stage}</span>
          <SessionMenu>
              {view.allowedActions.includes("pause") && (
                <StepButton secondary action={pauseAction.bind(null, view.sessionId)} label="Pause and come back later" pendingLabel="Pausing..." />
              )}
              <Link className="button secondary" href={`/learn/${view.sessionId}/summary`}>
                Session summary
              </Link>
              <Link className="button tertiary" href="/dashboard">
                Back to today
              </Link>
          </SessionMenu>
        </div>
        <Position view={view} />
      </header>
      {view.budgetExceeded && (
        <p role="status" className="notice">
          We have reached this session&apos;s limit for personalised help, so some content comes from our standard
          material instead.
        </p>
      )}
      <div className="session-grid">
        <div className="session-stage">{children}</div>
        <aside className="session-rail no-print" aria-label="Help for this step">
          <WhyThis stage={context.stage} learning={context.learning} why={context.why} next={context.next} />
          {rail}
          {showTutor && <TutorChat key={tutorKey(view)} sessionId={view.sessionId} conceptId={view.conceptId} conceptName={view.conceptName} />}
        </aside>
      </div>
    </div>
  );
}
