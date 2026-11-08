import Link from "next/link";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { MAX_REVIEW_ITEMS } from "@tutorio/core";
import { getAuth, getLearning } from "@/lib/server";
import { MasteryBadge } from "../_components/mastery-badge";
import { Breadcrumbs } from "../_components/page-chrome";
import { StartReviewForm } from "../_components/start-review-form";

export const dynamic = "force-dynamic";

const day = (iso: string): string => iso.slice(0, 10);

/** Review hub (screen 9): what is due, what is open, and when the next check comes. */
export default async function ReviewPage() {
  const session = await getAuth().api.getSession({ headers: await headers() });
  if (!session) redirect("/sign-in");
  const learning = getLearning();
  const dashboard = await learning.getDashboard(session.user.id);
  const details = (await Promise.all(dashboard.courses.map((c) => learning.getCourseDetail(session.user.id, c.courseId)))).flatMap((d) => (d === null ? [] : [d]));
  const open = dashboard.resumableSessions.filter((s) => s.mode === "review");
  const courseIds = [...new Set(dashboard.dueReviews.map((d) => d.courseId))];
  const upcoming = details
    .flatMap((d) => d.concepts.filter((c) => c.nextReviewAt !== null && c.status !== "due_review").map((c) => ({ course: d.title, name: c.name, state: c.state, at: c.nextReviewAt ?? "" })))
    .sort((a, b) => a.at.localeCompare(b.at));

  return (
    <>
      <Breadcrumbs items={[{ label: "Dashboard", href: "/dashboard" }, { label: "Reviews" }]} />
      <h1>Reviews</h1>
      <p>
        A review is a short check on something you already earned. You get one fresh question per concept and a single nudge at most, so your
        answer counts as your own. Answering without help a week or more after you first showed proficiency earns <strong>Mastered</strong>.
      </p>

      {open.length > 0 && (
        <section aria-labelledby="open-heading" className="panel">
          <h2 id="open-heading">A review is open</h2>
          <ul className="plain">
            {open.map((s) => (
              <li key={s.sessionId} className="card-row">
                <span>
                  {s.courseTitle} <span className="muted">({s.status === "PAUSED" ? "paused" : "in progress"})</span>
                </span>
                <Link className="button small" href={`/learn/${s.sessionId}`}>
                  Resume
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
            {courseIds.map((courseId) => {
              const mine = dashboard.dueReviews.filter((d) => d.courseId === courseId);
              return (
                <li key={courseId} className="card">
                  <div className="card-row">
                    <h3>
                      <Link href={`/courses/${courseId}`}>{mine[0]?.courseTitle}</Link>
                    </h3>
                    <StartReviewForm courseId={courseId} label={`Start review (${String(Math.min(mine.length, MAX_REVIEW_ITEMS))} ${mine.length === 1 ? "question" : "questions"})`} />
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
