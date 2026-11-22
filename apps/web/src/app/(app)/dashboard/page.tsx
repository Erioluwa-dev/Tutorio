import Link from "next/link";
import { cookies, headers } from "next/headers";
import { redirect } from "next/navigation";
import type { Dashboard, DashboardCourse, DashboardDueReview, DashboardMisconception } from "@tutorio/learning";
import { getAuth, getLearning } from "@/lib/server";
import { FirstUseNotice } from "../_components/first-use-notice";
import { MasteryBadge } from "../_components/mastery-badge";
import { ProgressMeter } from "../_components/page-chrome";
import { FadingSoon, GoalStat, Milestones, StreakStat, StrengthMeter } from "../_components/progression";
import { parseTzOffset, TZ_COOKIE } from "../_components/timezone";
import { StartCourseForm } from "../_components/start-course-form";
import { StartReviewForm } from "../_components/start-review-form";
import { StartSessionForm } from "../_components/start-session-form";
import { SignOutButton } from "./sign-out-button";

export const dynamic = "force-dynamic";

const ACTIONS: Record<string, string> = {
  teach: "Learn",
  practice: "Practice",
  prerequisite_check: "Review a prerequisite:",
  advance: "Move on to",
  review: "Review",
  complete: "Finish up",
};

const day = (iso: string): string => iso.slice(0, 10);
const done = (s: string): boolean => s === "PROFICIENT" || s === "MASTERED";

function daysLeft(course: DashboardCourse): string | null {
  if (course.targetDate === null) return null;
  const days = Math.ceil((Date.parse(course.targetDate) - Date.now()) / 86_400_000);
  if (days < 0) return `target date ${day(course.targetDate)} has passed`;
  if (days === 0) return "target date is today";
  return `${String(days)} ${days === 1 ? "day" : "days"} to your target date`;
}

const times = (n: number): string => `${String(n)} ${n === 1 ? "time" : "times"}`;

/** Where a mix-up was seen: graded answers, the tutor chat, or both. Chat sightings are labelled so they never read as grades. */
function mixupSource(m: DashboardMisconception): string {
  const parts = [
    ...(m.evidenceCount > 0 ? [`in your answers ${times(m.evidenceCount)}`] : []),
    ...(m.chatSignalCount > 0 ? [`noticed in chat ${times(m.chatSignalCount)}`] : []),
  ];
  return `${m.conceptName}, ${parts.join(", ")}`;
}

/** Plain-language reason a concept needs another look. */
function weakReason(state: "DEVELOPING" | "REGRESSED"): string {
  return state === "REGRESSED"
    ? "your last two answers were not right, so it is marked as needing review"
    : "you have started getting it right, but have not yet shown it without hints in a new situation";
}

/** Reviews first (the policy puts them before new material), then the stored recommendation. */
function NextBest({ dashboard }: { dashboard: Dashboard }) {
  const due = dashboard.dueReviews;
  const rec = dashboard.nextRecommendedAction;
  if (due.length > 0) {
    const first = due[0] as DashboardDueReview;
    const sameCourse = due.filter((d) => d.courseId === first.courseId);
    return (
      <section className="panel feature" aria-labelledby="next-heading">
        <p className="eyebrow">Best next step</p>
        <h2 id="next-heading">
          Review {sameCourse.length === 1 ? first.conceptName : `${String(sameCourse.length)} concepts`}
        </h2>
        <p>
          You earned {sameCourse.length === 1 ? "this" : "these"} a while ago in {first.courseTitle}. A short check shows it has stuck, and
          passing it moves the next check further away.
        </p>
        <div className="actions">
          <StartReviewForm courseId={first.courseId} label="Start review" />
          <Link className="button secondary" href="/review">
            All reviews
          </Link>
        </div>
      </section>
    );
  }
  if (rec !== null) {
    const resumable = dashboard.resumableSessions.find((s) => s.sessionId === rec.sessionId);
    const course =
      dashboard.courses.find((c) => c.courseId === rec.courseId) ??
      dashboard.courses.find((c) => c.mastery.some((m) => m.conceptId === rec.conceptId)) ??
      dashboard.courses[0];
    if (rec.action !== "complete") {
      return (
        <section className="panel feature" aria-labelledby="next-heading">
          <p className="eyebrow">Best next step{rec.courseTitle !== null ? ` · ${rec.courseTitle}` : ""}</p>
          <h2 id="next-heading">
            {ACTIONS[rec.action] ?? "Continue with"} {rec.conceptName}
          </h2>
          <p>{rec.reason}</p>
          <div className="actions">
            {resumable ? (
              <Link className="button" href={`/learn/${resumable.sessionId}`}>
                Resume session
              </Link>
            ) : (
              course && <StartSessionForm courseId={course.courseId} conceptId={rec.conceptId} label="Start this step" />
            )}
          </div>
        </section>
      );
    }
  }
  const everyConceptDone = dashboard.courses.every((c) => c.mastery.every((m) => done(m.state)));
  return (
    <section className="panel ok" aria-labelledby="next-heading">
      <h2 id="next-heading">{everyConceptDone ? "You are all caught up" : "Nothing is waiting for you"}</h2>
      <p>
        {everyConceptDone
          ? "Every concept in your courses is proficient or mastered, and no reviews are due. Reviews will appear here when they are."
          : "Open a course to choose what to work on."}
      </p>
      <Link className="button" href="/courses/new">
        Start a new course
      </Link>
    </section>
  );
}

function CourseCard({ course }: { course: DashboardCourse }) {
  const finished = course.mastery.filter((m) => done(m.state)).length;
  const left = daysLeft(course);
  return (
    <li className="card">
      <h3>
        <Link href={`/courses/${course.courseId}`}>{course.title}</Link>
      </h3>
      <ProgressMeter value={finished} max={course.mastery.length} label={`${course.title}: concepts proficient or mastered`}>
        <p className="muted">
          {finished} of {course.mastery.length} concepts proficient or mastered{left !== null ? ` · ${left}` : ""}
        </p>
      </ProgressMeter>
      <ul className="plain concept-strengths">
        {course.mastery.map((m) => (
          <li key={m.conceptId} className="card-row">
            <Link href={`/courses/${course.courseId}/concepts/${m.conceptId}`}>{m.name}</Link>
            <MasteryBadge state={m.state} />
            {m.strength !== null && <StrengthMeter value={m.strength} label={m.name} />}
          </li>
        ))}
      </ul>
    </li>
  );
}

function LoadError() {
  return (
    <section role="alert" aria-labelledby="load-heading" className="panel danger">
      <h2 id="load-heading">We could not load your dashboard</h2>
      <p>Your progress is saved. This is usually brief; try again in a moment.</p>
      <a className="button" href="/dashboard">
        Try again
      </a>
    </section>
  );
}

export default async function DashboardPage() {
  // Re-checked here: layouts don't re-render on every navigation, so the page must not rely on them.
  const session = await getAuth().api.getSession({ headers: await headers() });
  if (!session) redirect("/sign-in");
  let dashboard: Dashboard | null = null;
  const tzOffset = parseTzOffset((await cookies()).get(TZ_COOKIE)?.value);
  try {
    dashboard = await getLearning().getDashboard(session.user.id, tzOffset);
  } catch (e) {
    // Logged without student data; the page shows a retry instead of the generic error screen.
    console.error(JSON.stringify({ event: "dashboard.load_failed", message: e instanceof Error ? e.message : "unknown" }));
  }

  return (
    <div className="wide-page today">
      <div className="page-head">
        <div>
          <p className="eyebrow">Today</p>
          <h1>Welcome back, {session.user.name}</h1>
        </div>
        <div className="links">
          <Link className="button secondary" href="/semester">
            My semester
          </Link>
          <Link className="button secondary" href="/courses/new">
            Start a new course
          </Link>
        </div>
      </div>

      <FirstUseNotice />

      {dashboard === null ? (
        <LoadError />
      ) : dashboard.courses.length === 0 ? (
        <section aria-labelledby="start-heading">
          <h2 id="start-heading">Start learning something new</h2>
          <p>Tell us what you want to learn. A short check first, about 5 minutes, so we can begin at the right place for you.</p>
          <StartCourseForm />
        </section>
      ) : (
        <>
          <ul className="stat-row" aria-label="Your progress today">
            <StreakStat streak={dashboard.progress.streak} />
            <GoalStat goal={dashboard.progress.dailyGoal} />
            <li className="stat">
              <span className="num">{dashboard.courses.reduce((n, c) => n + c.mastery.filter((m) => done(m.state)).length, 0)}</span>
              <span className="label">concepts proficient or mastered</span>
            </li>
            <li className="stat">
              <span className="num">{dashboard.dueReviews.length}</span>
              <span className="label">{dashboard.dueReviews.length === 1 ? "review due" : "reviews due"}</span>
            </li>
          </ul>

          <div className="today-grid">
            <div>
              <NextBest dashboard={dashboard} />

              {dashboard.progress.calibrationAdvice !== null && (
                <p className="notice" role="note">
                  <strong>About your confidence:</strong> {dashboard.progress.calibrationAdvice}
                </p>
              )}

              {dashboard.resumableSessions.length > 0 && (
                <section aria-labelledby="resume-heading">
                  <h2 id="resume-heading">Pick up where you left off</h2>
                  <ul className="cards">
                    {dashboard.resumableSessions.map((s) => (
                      <li key={s.sessionId} className="card card-row">
                        <span>
                          <Link href={`/learn/${s.sessionId}`}>{s.mode === "review" ? `Review: ${s.courseTitle}` : s.conceptName}</Link>{" "}
                          <span className="muted">
                            ({s.status === "PAUSED" ? "paused" : "in progress"}, started {day(s.startedAt)})
                          </span>
                        </span>
                        <Link className="button secondary small" href={`/learn/${s.sessionId}`}>
                          Resume
                        </Link>
                      </li>
                    ))}
                  </ul>
                </section>
              )}

              {dashboard.dueReviews.length > 0 && (
                <section aria-labelledby="reviews-heading">
                  <h2 id="reviews-heading">Reviews due</h2>
                  <ul className="cards">
                    {[...new Set(dashboard.dueReviews.map((d) => d.courseId))].map((courseId) => {
                      const mine = dashboard.dueReviews.filter((d) => d.courseId === courseId);
                      return (
                        <li key={courseId} className="card">
                          <div className="card-row">
                            <strong>{mine[0]?.courseTitle}</strong>
                            <StartReviewForm courseId={courseId} label={`Start review (${String(mine.length)})`} secondary />
                          </div>
                          <ul className="plain">
                            {mine.map((d) => (
                              <li key={d.conceptId}>
                                {d.conceptName} <MasteryBadge state={d.masteryState} />
                                {d.dueAt !== null && <span className="muted"> due since {day(d.dueAt)}</span>}
                              </li>
                            ))}
                          </ul>
                        </li>
                      );
                    })}
                  </ul>
                </section>
              )}

              <section aria-labelledby="courses-heading">
                <h2 id="courses-heading">Your courses</h2>
                <ul className="cards">
                  {dashboard.courses.map((course) => (
                    <CourseCard key={course.courseId} course={course} />
                  ))}
                </ul>
              </section>
            </div>

            <aside className="today-side" aria-label="Milestones and weak spots">
              <FadingSoon fading={dashboard.progress.fading} now={Date.now()} utcOffsetMinutes={tzOffset} />
              <section aria-labelledby="milestones-heading" className="panel">
                <h2 id="milestones-heading">Milestones</h2>
                <p className="help">Earned by what you can do, never by time spent.</p>
                <Milestones milestones={dashboard.progress.milestones} />
              </section>

              {(dashboard.weakAreas.concepts.length > 0 || dashboard.weakAreas.misconceptions.length > 0) && (
                <section aria-labelledby="weak-heading" className="panel">
                  <h2 id="weak-heading">Worth another look</h2>
                  <ul>
                    {dashboard.weakAreas.concepts.map((c) => (
                      <li key={c.conceptId}>
                        <strong>{c.name}</strong>: {weakReason(c.state)}.
                      </li>
                    ))}
                  </ul>
                  {dashboard.weakAreas.misconceptions.length > 0 && (
                    <>
                      <h3>Ideas that tripped you up</h3>
                      <ul>
                        {dashboard.weakAreas.misconceptions.map((m) => (
                          <li key={m.misconceptionId}>
                            {m.description}{" "}
                            <span className="muted">({mixupSource(m)})</span>
                          </li>
                        ))}
                      </ul>
                    </>
                  )}
                </section>
              )}
            </aside>
          </div>
        </>
      )}
      <div className="actions">
        <SignOutButton />
      </div>
    </div>
  );
}
