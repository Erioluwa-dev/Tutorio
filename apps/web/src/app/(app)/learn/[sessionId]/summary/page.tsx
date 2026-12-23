import Link from "next/link";
import { headers } from "next/headers";
import { notFound, redirect } from "next/navigation";
import { getAuth, getLearning } from "@/lib/server";
import { MasteryBadge, masteryLabel } from "../../../_components/mastery-badge";
import { StartReviewForm } from "../../../_components/start-review-form";
import { StartSessionForm } from "../../../_components/start-session-form";
import "../learn.css";

export const dynamic = "force-dynamic";

const ACTION_LABEL: Record<string, string> = {
  teach: "Learn",
  practice: "Practice",
  prerequisite_check: "Revisit a foundation:",
  advance: "Move on to",
  review: "Review",
  complete: "You are done with this course for now",
};

/** End-of-session recap (screen 8): what moved, what is still weak, and the suggested next step. */
export default async function SessionSummaryPage({ params }: { params: Promise<{ sessionId: string }> }) {
  const { sessionId } = await params;
  const session = await getAuth().api.getSession({ headers: await headers() });
  if (!session) redirect("/sign-in");
  const result = await getLearning().getSessionSummary(session.user.id, sessionId);
  if (!result.ok) notFound();
  const sum = result.value;
  const review = sum.mode === "review";

  return (
    <>
      <div className="summary-bar">
        <Link className="icon-btn" href={`/courses/${sum.courseId}`} aria-label={`Back to ${sum.courseTitle}`}>
          <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <path d="m15 6-6 6 6 6" />
          </svg>
        </Link>
        <span className="summary-bar-title">{sum.courseTitle}</span>
      </div>
      <h1>{review ? "Review summary" : "Session summary"}</h1>
      <p className="muted">
        {sum.courseTitle}, started {new Date(sum.startedAt).toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" })}
        {sum.resumable ? ". This session is still open." : "."}
      </p>

      <section aria-labelledby="done-heading">
        <h2 id="done-heading">What you did</h2>
        {sum.answered === 0 ? (
          <p>No answers yet in this session.</p>
        ) : (
          <ul className="stats">
            <li>
              <strong>{sum.answered}</strong> {sum.answered === 1 ? "answer" : "answers"}
            </li>
            <li>
              <strong>{sum.correct}</strong> correct
            </li>
            <li>
              <strong>{sum.helped}</strong> with bigger hints
            </li>
          </ul>
        )}
      </section>

      <section aria-labelledby="moved-heading">
        <h2 id="moved-heading">What moved</h2>
        {sum.moved.length === 0 ? (
          <p>No concept changed level in this session. Levels change when your answers add up to new evidence.</p>
        ) : (
          <ul className="cards">
            {sum.moved.map((m) => (
              <li key={m.conceptId} className="card">
                <div className="card-row">
                  <strong>{m.name}</strong>
                  <span>
                    <MasteryBadge state={m.fromState} /> <span aria-label="became">→</span> <MasteryBadge state={m.toState} />
                  </span>
                </div>
                <p className="sr-only">
                  {masteryLabel(m.fromState)} to {masteryLabel(m.toState)}
                </p>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section aria-labelledby="weak-heading">
        <h2 id="weak-heading">Still weak</h2>
        {sum.stillWeak.length === 0 ? (
          <p>Nothing in this course is flagged as weak right now.</p>
        ) : (
          <ul className="cards">
            {sum.stillWeak.map((w) => (
              <li key={w.conceptId} className="card">
                <div className="card-row">
                  <strong>{w.name}</strong>
                  <MasteryBadge state={w.state} />
                </div>
                <p>{w.why}</p>
                <Link className="btn btn-secondary btn-sm" href={`/courses/${sum.courseId}/concepts/${w.conceptId}`}>
                  Revise {w.name}
                </Link>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section aria-labelledby="next-heading" className="panel feature">
        <h2 id="next-heading">Suggested next step</h2>
        <p>
          <strong>
            {sum.next.action === "complete" && !sum.courseComplete ? "Nothing new is ready yet" : (ACTION_LABEL[sum.next.action] ?? "Continue with")}
            {sum.next.action === "complete" ? "" : ` ${sum.next.conceptName}`}
          </strong>
        </p>
        <p>{sum.next.reason}</p>
        <div className="actions">
          {sum.resumable && (
            <Link className="btn btn-primary" href={`/learn/${sum.sessionId}`}>
              Continue this session
            </Link>
          )}
          {sum.next.action === "review" ? (
            <StartReviewForm courseId={sum.courseId} label="Start a review" secondary={sum.resumable} />
          ) : (
            sum.next.action !== "complete" && (
              <StartSessionForm courseId={sum.courseId} conceptId={sum.next.conceptId} label={`Start on ${sum.next.conceptName}`} secondary={sum.resumable} />
            )
          )}
          <Link className="btn btn-secondary" href={`/courses/${sum.courseId}`}>
            Back to the course
          </Link>
        </div>
      </section>
    </>
  );
}
