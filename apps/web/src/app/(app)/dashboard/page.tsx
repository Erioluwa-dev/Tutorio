import Link from "next/link";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import type { AttemptOutcome, Dashboard } from "@tutorio/learning";
import { isAdmin } from "@/lib/admin";
import { getAuth, getLearning } from "@/lib/server";
import { MasteryBadge } from "../_components/mastery-badge";
import { StartCourseForm } from "../_components/start-course-form";
import { StartSessionForm } from "../_components/start-session-form";
import { SignOutButton } from "./sign-out-button";

export const dynamic = "force-dynamic";

const OUTCOMES: Record<AttemptOutcome, string> = {
  correct: "Correct",
  partially_correct: "Partly correct",
  incorrect: "Not yet correct",
  insufficient_evidence: "Could not be graded",
};

const ACTIONS: Record<string, string> = {
  teach: "Learn",
  practice: "Practice",
  prerequisite_check: "Review a prerequisite for",
  advance: "Move on to",
  review: "Review",
  complete: "Finish up",
};

const day = (iso: string) => iso.slice(0, 10);

function Recommendation({ dashboard }: { dashboard: Dashboard }) {
  const rec = dashboard.nextRecommendedAction;
  if (rec === null) return null;
  const resumable = dashboard.resumableSessions.find((s) => s.sessionId === rec.sessionId);
  const course = dashboard.courses.find((c) => c.courseId === rec.courseId) ??
    dashboard.courses.find((c) => c.mastery.some((m) => m.conceptId === rec.conceptId)) ??
    dashboard.courses[0];
  return (
    <section aria-labelledby="next-heading">
      <h2 id="next-heading">Next step</h2>
      <p>
        <strong>
          {ACTIONS[rec.action] ?? "Continue with"} {rec.conceptName}
        </strong>
      </p>
      <p>{rec.reason}</p>
      {resumable ? (
        <Link className="button" href={`/learn/${resumable.sessionId}`}>
          Resume session
        </Link>
      ) : (
        course && <StartSessionForm courseId={course.courseId} conceptId={rec.conceptId} label="Start this step" />
      )}
    </section>
  );
}

export default async function DashboardPage() {
  // Re-checked here: layouts don't re-render on every navigation, so the page must not rely on them.
  const session = await getAuth().api.getSession({ headers: await headers() });
  if (!session) redirect("/sign-in");
  const dashboard = await getLearning().getDashboard(session.user.id);

  return (
    <>
      <nav aria-label="Account" className="links">
        <Link href="/settings">Settings</Link>
        {isAdmin(session.user.email, process.env) && <Link href="/admin">Admin</Link>}
      </nav>
      <h1>Welcome, {session.user.name}</h1>
      <p>
        <Link className="button" href="/courses/new">Start a new course</Link>
      </p>
      {dashboard.courses.length === 0 ? (
        <section aria-labelledby="start-heading">
          <h2 id="start-heading">Start learning something new</h2>
          <p>A short check first, so we can begin at the right place for you.</p>
          <StartCourseForm />
        </section>
      ) : (
        <>
          <Recommendation dashboard={dashboard} />

          <section aria-labelledby="reviews-heading">
            <h2 id="reviews-heading">Reviews due</h2>
            {dashboard.dueReviews.length === 0 ? (
              <p>No reviews are due right now.</p>
            ) : (
              <ul>
                {dashboard.dueReviews.map((review) => (
                  <li key={`${review.courseId}:${review.conceptId}`}>
                    {review.conceptName} <StartSessionForm courseId={review.courseId} conceptId={review.conceptId} label="Practice due concept" />
                  </li>
                ))}
              </ul>
            )}
          </section>

          {dashboard.resumableSessions.length > 0 && (
            <section aria-labelledby="resume-heading">
              <h2 id="resume-heading">Pick up where you left off</h2>
              <ul>
                {dashboard.resumableSessions.map((s) => (
                  <li key={s.sessionId}>
                    <Link href={`/learn/${s.sessionId}`}>{s.conceptName}</Link>{" "}
                    {s.status === "PAUSED" ? "(paused)" : "(in progress)"}, started {day(s.startedAt)}
                  </li>
                ))}
              </ul>
            </section>
          )}

          <section aria-labelledby="courses-heading">
            <h2 id="courses-heading">Your progress</h2>
            {dashboard.courses.map((course) => (
              <article key={course.courseId}>
                <h3><Link href={`/courses/${course.courseId}`}>{course.title}</Link></h3>
                <ul className="plain">
                  {course.mastery.map((m) => (
                    <li key={m.conceptId}>
                      {m.name} <MasteryBadge state={m.state} />{" "}
                      <Link href={`/courses/${course.courseId}/concepts/${m.conceptId}`}>Study notes</Link>
                    </li>
                  ))}
                </ul>
              </article>
            ))}
          </section>

          <section aria-labelledby="weak-heading">
            <h2 id="weak-heading">Worth another look</h2>
            {dashboard.weakAreas.concepts.length === 0 && dashboard.weakAreas.misconceptions.length === 0 ? (
              <p>Nothing is flagged right now.</p>
            ) : (
              <>
                <ul>
                  {dashboard.weakAreas.concepts.map((c) => (
                    <li key={c.conceptId}>
                      {c.name}: {c.state === "REGRESSED" ? "it has slipped since you last practiced" : "still developing"}
                    </li>
                  ))}
                </ul>
                {dashboard.weakAreas.misconceptions.length > 0 && (
                  <>
                    <h3>Ideas that tripped you up</h3>
                    <ul>
                      {dashboard.weakAreas.misconceptions.map((m) => (
                        <li key={m.misconceptionId}>
                          {m.description} ({m.conceptName}, seen {String(m.evidenceCount)} {m.evidenceCount === 1 ? "time" : "times"})
                        </li>
                      ))}
                    </ul>
                  </>
                )}
              </>
            )}
          </section>

          <section aria-labelledby="recent-heading">
            <h2 id="recent-heading">Recent activity</h2>
            {dashboard.recentActivity.length === 0 ? (
              <p>No answers yet.</p>
            ) : (
              <ul>
                {dashboard.recentActivity.map((a) => (
                  <li key={a.attemptId}>
                    {day(a.createdAt)}: {a.conceptName} - {OUTCOMES[a.outcome]}
                    {a.maxHintLevel > 0 ? `, used hints up to level ${String(a.maxHintLevel)}` : ""}
                  </li>
                ))}
              </ul>
            )}
          </section>
        </>
      )}
      <SignOutButton />
    </>
  );
}
