import Link from "next/link";
import type { MasteryState } from "@tutorio/core";
import { MAX_REVIEW_ITEMS } from "@tutorio/core";
import type { DashboardDueReview, DashboardSession } from "@tutorio/learning";
import { MasteryBadge } from "../_components/mastery-badge";
import { StartReviewForm } from "../_components/start-review-form";

const day = (iso: string): string => iso.slice(0, 10);

export interface UpcomingReview {
  course: string;
  name: string;
  state: MasteryState;
  at: string;
}

export interface ReviewData {
  /** Review sessions already open (in progress or paused). */
  open: DashboardSession[];
  dueReviews: DashboardDueReview[];
  /** Concepts with a scheduled check that is not due yet, soonest first. */
  upcoming: UpcomingReview[];
}

/** Review hub (screen 9): what is due, what is open, and when the next check comes. */
export function ReviewView({ open, dueReviews, upcoming }: ReviewData) {
  const courseIds = [...new Set(dueReviews.map((d) => d.courseId))];
  return (
    <>
      <h1>Reviews</h1>
      <p>
        A review is a short check on something you already earned. You get one fresh question per concept and a single nudge at most, so your
        answer counts as your own. Answering without help a week or more after you first showed proficiency earns <strong>Mastered</strong>.
      </p>

      {open.length > 0 && (
        <section aria-labelledby="open-heading">
          <h2 id="open-heading">A review is open</h2>
          <ul className="cards">
            {open.map((s) => (
              <li key={s.sessionId}>
                <Link className="row-link" href={`/learn/${s.sessionId}`}>
                  <span className="row-link-body">
                    <span className="row-link-title">{s.courseTitle}</span>
                    <span className="row-link-meta">{s.status === "PAUSED" ? "Paused" : "In progress"}</span>
                  </span>
                  <span className="row-link-action">Resume</span>
                </Link>
              </li>
            ))}
          </ul>
        </section>
      )}

      <section aria-labelledby="due-heading">
        <h2 id="due-heading">Due now</h2>
        {courseIds.length === 0 ? (
          <p>Nothing is due. {upcoming[0] !== undefined ? `Your next check is ${upcoming[0].name} on ${day(upcoming[0].at)}.` : "Reviews start once a concept becomes proficient."}</p>
        ) : (
          <ul className="cards">
            {courseIds.map((courseId, i) => {
              const mine = dueReviews.filter((d) => d.courseId === courseId);
              return (
                <li key={courseId} className="card">
                  <div className="card-row">
                    <h3>{mine[0]?.courseTitle}</h3>
                    <Link className="btn btn-quiet btn-sm" href={`/courses/${courseId}`}>
                      Course page
                    </Link>
                  </div>
                  <ul className="plain">
                    {mine.map((d) => (
                      <li key={d.conceptId}>
                        {d.conceptName} <MasteryBadge state={d.masteryState} />
                        {d.dueAt !== null && <span className="muted"> due since {day(d.dueAt)}</span>}
                      </li>
                    ))}
                  </ul>
                  {mine.length > MAX_REVIEW_ITEMS && <p className="muted">A review covers {String(MAX_REVIEW_ITEMS)} concepts at a time; the rest stay due for the next one.</p>}
                  <div className="actions">
                    {/* One primary action per screen: the first course's review; the others are outlined. */}
                    <StartReviewForm
                      courseId={courseId}
                      label={`Start review (${String(Math.min(mine.length, MAX_REVIEW_ITEMS))} ${mine.length === 1 ? "question" : "questions"})`}
                      secondary={i > 0}
                    />
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </section>

      {upcoming.length > 0 && (
        <section aria-labelledby="later-heading">
          <h2 id="later-heading">Coming up</h2>
          <ul>
            {upcoming.map((u) => (
              <li key={`${u.course}:${u.name}`}>
                {day(u.at)}: {u.name} <span className="muted">({u.course})</span>
              </li>
            ))}
          </ul>
        </section>
      )}
    </>
  );
}
