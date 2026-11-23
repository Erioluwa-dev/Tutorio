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
import "../learn.css";

// Steps with a concept on screen and nothing being graded; the service enforces the same rule.
const TUTOR_VIEWS = new Set<SessionView["kind"]>(["teaching", "practice_question", "feedback", "reteach", "prerequisite_check"]);

const tutorKey = (view: SessionView): string => [view.kind, view.conceptName, "question" in view ? view.question.id : ""].join(":");

/** The progress bar and the step count in words: the starting check, a review, or the concept's place in the course. */
function Position({ view }: { view: SessionView }) {
  const { progress } = view;
  const [current, total, label, text] =
    progress.diagnostic !== null
      ? [progress.diagnostic.current, progress.diagnostic.total, "Progress through the starting check", "Question"]
      : progress.review !== null
        ? [progress.review.current, progress.review.total, "Progress through the review", "Review"]
        : [progress.concept.position, progress.concept.total, "Concepts in this course", "Concept"];
  return (
    <div className="session-progress">
      <ProgressMeter value={current} max={total} label={label} />
      <span className="session-count">
        {text} {current} of {total}
      </span>
    </div>
  );
}

/**
 * Chrome shared by every learning screen, built from state alone, never agent output.
 * Top bar: a leave button, where you are, the stage, progress with a step count, and an overflow menu.
 * Stage: the one thing to do now. Rail (beside the stage on desktop, under it on phones): why this step, help, the tutor.
 */
export function ViewFrame({ view, children, rail }: { view: SessionView; children: ReactNode; rail?: ReactNode }) {
  const { context, progress } = view;
  const showTutor = TUTOR_VIEWS.has(view.kind) && context.mode !== "review";
  const learning = progress.diagnostic === null && progress.review === null;
  return (
    <div className="session-shell">
      <header className="session-top" aria-labelledby="session-title">
        <div className="session-top-row">
          <Link className="icon-btn session-leave" href={`/courses/${view.courseId}`} aria-label={`Leave the session and go back to ${context.courseTitle}. Your place is saved.`}>
            <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
              <path d="M6 6l12 12" />
              <path d="M18 6 6 18" />
            </svg>
          </Link>
          <div className="session-where">
            <span className="session-course">{context.courseTitle}</span>
            <h1 id="session-title">{context.mode === "review" ? "Review" : view.conceptName}</h1>
          </div>
          <div className="session-chips">
            <span className="stage-pill">{context.stage}</span>
            {learning && <MasteryBadge state={progress.masteryState} />}
          </div>
          {/* Keyed by screen so the menu starts closed on every new step (an open disclosure would otherwise carry over). */}
          <SessionMenu key={view.kind}>
            {view.allowedActions.includes("pause") && (
              <StepButton className="btn btn-secondary btn-sm btn-block" action={pauseAction.bind(null, view.sessionId)} label="Pause and come back later" pendingLabel="Pausing..." />
            )}
            <Link className="btn btn-secondary btn-sm btn-block" href={`/learn/${view.sessionId}/summary`}>
              Session summary
            </Link>
            <Link className="btn btn-quiet btn-sm btn-block" href="/dashboard">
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
