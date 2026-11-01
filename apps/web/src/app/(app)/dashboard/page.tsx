import Link from "next/link";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import type { AttemptOutcome, Dashboard, DashboardCourse } from "@tutorio/learning";
import { getAuth, getLearning } from "@/lib/server";
import { MasteryBadge, MasteryMeter } from "../_components/mastery-badge";
import { StartCourseForm } from "../_components/start-course-form";
import { StartSessionForm } from "../_components/start-session-form";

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

const DATE = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short" });
const day = (iso: string) => DATE.format(new Date(iso));

function greeting(): string {
  const h = new Date().getHours();
  return h < 12 ? "Good morning" : h < 18 ? "Good afternoon" : "Good evening";
}

function proficient(course: DashboardCourse): number {
  return course.mastery.filter((m) => m.state === "PROFICIENT" || m.state === "MASTERED").length;
}

function NextStep({ dashboard }: { dashboard: Dashboard }) {
  const rec = dashboard.nextRecommendedAction;
  if (rec === null) {
    return (
      <section className="hero-step" aria-labelledby="next-heading">
        <p className="eyebrow" id="next-heading">Next step</p>
        <h2 className="display">You are all caught up.</h2>
        <p className="lede">Nothing is waiting on you. Start something new, or revisit a concept below.</p>
        <Link className="button" href="/courses/new">Start a new course</Link>
      </section>
    );
  }
  const resumable = dashboard.resumableSessions.find((s) => s.sessionId === rec.sessionId);
  const course =
    dashboard.courses.find((c) => c.courseId === rec.courseId) ??
    dashboard.courses.find((c) => c.mastery.some((m) => m.conceptId === rec.conceptId)) ??
    dashboard.courses[0];
  return (
    <section className="hero-step" aria-labelledby="next-heading">
      <p className="eyebrow" id="next-heading">
        Next step{course ? <> · <span>{course.title}</span></> : null}
      </p>
      <h2 className="display">
        <span className="display-verb">{ACTIONS[rec.action] ?? "Continue with"}</span> {rec.conceptName}
      </h2>
      <p className="lede">{rec.reason}</p>
      <div className="row">
        {resumable ? (
          <Link className="button" href={`/learn/${resumable.sessionId}`}>Resume session →</Link>
        ) : (
          course && <StartSessionForm courseId={course.courseId} conceptId={rec.conceptId} label="Start this step →" />
        )}
        <span className="muted small">About 10 minutes</span>
      </div>
    </section>
  );
}

function EmptyState() {
  return (
    <div className="split">
      <section aria-labelledby="start-heading">
        <p className="eyebrow">Your first course</p>
        <h1 className="display" id="start-heading">What do you want to be able to <em>do</em>?</h1>
        <p className="lede">
          Name a topic. We start with a short check, about five minutes, so you begin where you actually are,
          not at page one.
        </p>
        <ol className="steps-list">
          <li><b>Check.</b> A few questions. Not knowing is a fine answer.</li>
          <li><b>Learn.</b> One small idea at a time.</li>
          <li><b>Prove it.</b> Solve it yourself, then in a new situation.</li>
        </ol>
      </section>
      <section className="sheet" aria-label="Start a course">
        <StartCourseForm />
      </section>
    </div>
  );
}

export default async function DashboardPage() {
  // Re-checked here: layouts don't re-render on every navigation, so the page must not rely on them.
  const session = await getAuth().api.getSession({ headers: await headers() });
  if (!session) redirect("/sign-in");
  const dashboard = await getLearning().getDashboard(session.user.id);
  const firstName = session.user.name.split(" ")[0] ?? session.user.name;

  if (dashboard.courses.length === 0) return <EmptyState />;

  const weakEmpty = dashboard.weakAreas.concepts.length === 0 && dashboard.weakAreas.misconceptions.length === 0;

  return (
    <>
      <h1 className="page-kicker">
        {greeting()}, {firstName}.
      </h1>

      <NextStep dashboard={dashboard} />

      {dashboard.resumableSessions.length > 0 && (
        <section aria-labelledby="resume-heading" className="block">
          <h2 className="section-label" id="resume-heading">Pick up where you left off</h2>
          <ul className="strip">
            {dashboard.resumableSessions.map((s) => (
              <li key={s.sessionId}>
                <Link href={`/learn/${s.sessionId}`} className="strip-item">
                  <span className="strip-title">{s.conceptName}</span>
                  <span className="muted small">
                    {s.status === "paused" ? "Paused" : "In progress"} · started {day(s.startedAt)}
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        </section>
      )}

      <div className="columns">
        <div>
          <section aria-labelledby="courses-heading" className="block">
            <div className="section-head">
              <h2 className="section-label" id="courses-heading">Your courses</h2>
              <Link href="/courses/new" className="small">+ New course</Link>
            </div>
            {dashboard.courses.map((course) => (
              <article key={course.courseId} className="course">
                <header className="course-head">
                  <h3>
                    <Link href={`/courses/${course.courseId}`}>{course.title}</Link>
                  </h3>
                  <span className="num small">
                    {proficient(course)}/{course.mastery.length} proficient
                  </span>
                </header>
                <ol className="ledger">
                  {course.mastery.map((m, i) => (
                    <li key={m.conceptId}>
                      <span className="num muted">{String(i + 1).padStart(2, "0")}</span>
                      <Link href={`/courses/${course.courseId}/concepts/${m.conceptId}`} className="ledger-name">
                        {m.name}
                      </Link>
                      <MasteryMeter state={m.state} />
                      <MasteryBadge state={m.state} />
                    </li>
                  ))}
                </ol>
              </article>
            ))}
          </section>
        </div>

        <aside>
          <section aria-labelledby="reviews-heading" className="block">
            <h2 className="section-label" id="reviews-heading">
              Reviews due {dashboard.dueReviews.length > 0 && <span className="count">{dashboard.dueReviews.length}</span>}
            </h2>
            {dashboard.dueReviews.length === 0 ? (
              <p className="muted small">Nothing to review today. Concepts come back here when they are due.</p>
            ) : (
              <ul className="list">
                {dashboard.dueReviews.map((review) => (
                  <li key={`${review.courseId}:${review.conceptId}`}>
                    <span>{review.conceptName}</span>
                    <StartSessionForm courseId={review.courseId} conceptId={review.conceptId} label="Review" variant="quiet" />
                  </li>
                ))}
              </ul>
            )}
          </section>

          <section aria-labelledby="weak-heading" className="block">
            <h2 className="section-label" id="weak-heading">Worth another look</h2>
            {weakEmpty ? (
              <p className="muted small">Nothing is flagged right now.</p>
            ) : (
              <>
                <ul className="list">
                  {dashboard.weakAreas.concepts.map((c) => (
                    <li key={c.conceptId}>
                      <span>{c.name}</span>
                      <span className="muted small">
                        {c.state === "REGRESSED" ? "Slipped since last practice" : "Still developing"}
                      </span>
                    </li>
                  ))}
                </ul>
                {dashboard.weakAreas.misconceptions.length > 0 && (
                  <>
                    <h3 className="minor">Ideas that tripped you up</h3>
                    <ul className="quotes">
                      {dashboard.weakAreas.misconceptions.map((m) => (
                        <li key={m.misconceptionId}>
                          <p>{m.description}</p>
                          <span className="muted small">
                            {m.conceptName} · seen {String(m.evidenceCount)} {m.evidenceCount === 1 ? "time" : "times"}
                          </span>
                        </li>
                      ))}
                    </ul>
                  </>
                )}
              </>
            )}
          </section>

          <section aria-labelledby="recent-heading" className="block">
            <h2 className="section-label" id="recent-heading">Recent activity</h2>
            {dashboard.recentActivity.length === 0 ? (
              <p className="muted small">No answers yet.</p>
            ) : (
              <ul className="log">
                {dashboard.recentActivity.map((a) => (
                  <li key={a.attemptId} data-outcome={a.outcome}>
                    <span className="num muted">{day(a.createdAt)}</span>
                    <span>
                      {a.conceptName}
                      <span className="muted small">
                        {" "}· {OUTCOMES[a.outcome]}
                        {a.maxHintLevel > 0 ? `, hint ${String(a.maxHintLevel)}` : ""}
                      </span>
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </section>
        </aside>
      </div>
    </>
  );
}
