import Link from "next/link";
import { cookies, headers } from "next/headers";
import { redirect } from "next/navigation";
import { listDueFlashcards, listEnrolments } from "@tutorio/db";
import type { Dashboard, DashboardMisconception, DropStep } from "@tutorio/learning";
import { semesterFilter } from "@/lib/semester-actions";
import { getAuth, getDb, getLearning, getMaterials, getModules } from "@/lib/server";
import { FirstUseNotice } from "../_components/first-use-notice";
import { FadingSoon, GoalStat, Milestones, StreakStat } from "../_components/progression";
import { parseTzOffset, TZ_COOKIE } from "../_components/timezone";
import { AlsoToday, pickStartHere, SemesterTiles, StartHereCard, type TodayModule } from "./today-view";
import "./today.css";
import { ExamPlanCard } from "./_backend/exam-plan";
import { ProgressNotices } from "./_backend/notices";
import { loadSemesterPlan } from "./_backend/semester-plan";
import { ReadinessRows, type ModuleReadiness } from "../_components/readiness";
import { collectReminders, type ReminderInput } from "@/lib/reminders";
import { TodayReminders } from "./reminders-view";

export const dynamic = "force-dynamic";

const done = (s: string): boolean => s === "PROFICIENT" || s === "MASTERED";
const times = (n: number): string => `${String(n)} ${n === 1 ? "time" : "times"}`;
const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

/** "Monday, 23 November" in the learner's own time zone (from the timezone cookie; UTC until it is set). */
function localDate(now: number, utcOffsetMinutes: number): string {
  const d = new Date(now + utcOffsetMinutes * 60_000);
  return `${WEEKDAYS[d.getUTCDay()] ?? ""}, ${String(d.getUTCDate())} ${MONTHS[d.getUTCMonth()] ?? ""}`;
}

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

function LoadError() {
  return (
    <section role="alert" aria-labelledby="load-heading" className="panel danger">
      <h2 id="load-heading">We could not load your dashboard</h2>
      <p>Your progress is saved. This is usually brief; try again in a moment.</p>
      <a className="btn btn-primary" href="/dashboard">
        Try again
      </a>
    </section>
  );
}

/** Streak, goal, milestones and weak spots: unchanged content, beside the plan on wide screens and below it on phones. */
function ProgressSide({ dashboard, now, tzOffset }: { dashboard: Dashboard; now: number; tzOffset: number }) {
  return (
    <aside className="today-side" aria-label="Your progress">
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

      {dashboard.progress.calibrationAdvice !== null && (
        <p className="notice" role="note">
          <strong>About your confidence:</strong> {dashboard.progress.calibrationAdvice}
        </p>
      )}

      <FadingSoon fading={dashboard.progress.fading} now={now} utcOffsetMinutes={tzOffset} />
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
                    {m.description} <span className="muted">({mixupSource(m)})</span>
                  </li>
                ))}
              </ul>
            </>
          )}
        </section>
      )}
    </aside>
  );
}

export default async function DashboardPage() {
  // Re-checked here: layouts don't re-render on every navigation, so the page must not rely on them.
  const session = await getAuth().api.getSession({ headers: await headers() });
  if (!session) redirect("/sign-in");
  const userId = session.user.id;
  const tzOffset = parseTzOffset((await cookies()).get(TZ_COOKIE)?.value);
  const now = Date.now();

  let dashboard: Dashboard | null = null;
  let modules: TodayModule[] = [];
  const [dash, mods] = await Promise.allSettled([
    getLearning().getDashboard(userId, tzOffset),
    Promise.all([listEnrolments(getDb(), userId), getMaterials().moduleFileCounts(userId)]),
  ]);
  if (dash.status === "fulfilled") dashboard = dash.value;
  else {
    // Logged without student data; the page shows a retry instead of the generic error screen.
    console.error(JSON.stringify({ event: "dashboard.load_failed", message: dash.reason instanceof Error ? dash.reason.message : "unknown" }));
  }
  if (mods.status === "fulfilled") {
    const [enrolments, counts] = mods.value;
    modules = enrolments.map((e) => ({ id: e.module.id, code: e.module.code, title: e.module.title, units: e.module.units, files: counts.get(e.module.id) ?? 0 }));
  } else {
    console.error(JSON.stringify({ event: "dashboard.modules_failed", message: mods.reason instanceof Error ? mods.reason.message : "unknown" }));
  }
  const semesterModules = mods.status === "fulfilled" ? mods.value[0].filter((e) => e.module.institution === semesterFilter.institution && e.module.level === semesterFilter.level && e.module.semester === semesterFilter.semester) : [];
  const semesterUnits = semesterModules.reduce((n, e) => n + (e.module.units ?? 0), 0);
  // A failed lookup only hides the class suggestion; Today still works without it.
  let dropStep: DropStep | null = null;
  try { dropStep = await getMaterials().getNextDropStep(userId); }
  catch (error) { console.error(JSON.stringify({ event: "dashboard.drop_step_failed", message: error instanceof Error ? error.message : "unknown" })); }
  const start = pickStartHere(dashboard, modules, dropStep);
  let examPick = null;
  let readiness: ModuleReadiness[] = [];
  let exams: ReminderInput["exams"] = [];
  if (mods.status === "fulfilled") {
    try {
      const plan = await loadSemesterPlan(getDb(), getModules(), userId, new Date());
      examPick = plan.startHere;
      readiness = plan.readiness;
      exams = plan.exams.map(({ module, exam }) => ({ moduleId: module.id, code: module.code, examAt: exam.examAt }));
    }
    catch (error) { console.error(JSON.stringify({ event: "dashboard.semester_plan_failed", message: error instanceof Error ? error.message : "unknown" })); }
  }
  const showExamPick = examPick !== null && (start.kind === "idle" || start.kind === "semester" || start.kind === "upload");
  let dueFlashcardDecks: ReminderInput["dueFlashcardDecks"] = [];
  try {
    const decks = new Map<string, number>();
    for (const card of await listDueFlashcards(getDb(), userId, new Date(now))) {
      const href = card.courseId !== null ? `/courses/${card.courseId}/flashcards` : card.moduleId !== null ? `/semester/${card.moduleId}/flashcards` : null;
      if (href !== null) decks.set(href, (decks.get(href) ?? 0) + 1);
    }
    dueFlashcardDecks = [...decks].map(([href, count]) => ({ href, count }));
  } catch (error) {
    // Reminders are a nudge; Today still renders without the flashcards one.
    console.error(JSON.stringify({ event: "dashboard.flashcards_due_failed", message: error instanceof Error ? error.message : "unknown" }));
  }
  const reminders = collectReminders({
    now: new Date(now),
    dueReviews: dashboard?.dueReviews ?? [],
    exams,
    streak: dashboard?.progress.streak ?? null,
    dueFlashcardDecks,
  });
  const hasCourses = dashboard !== null && dashboard.courses.length > 0;

  return (
    <div className="wide-page today">
      <div className="today-head">
        <div>
          <p className="eyebrow">{localDate(now, tzOffset)}</p>
          <h1>Your plan for today</h1>
        </div>
        {semesterModules.length > 0 && (
          <Link href="/semester" className="btn btn-secondary btn-sm">
            First semester · {semesterUnits} {semesterUnits === 1 ? "unit" : "units"}
          </Link>
        )}
      </div>

      <FirstUseNotice />
      <ProgressNotices userId={userId} />

      <div className={hasCourses ? "today-grid" : "today-single"}>
        <div className="today-main">
          {dashboard === null && <LoadError />}
          {showExamPick && examPick !== null ? <ExamPlanCard pick={examPick} /> : <StartHereCard start={start} />}
          <TodayReminders reminders={reminders} />
          <ReadinessRows items={readiness} />
          {dashboard !== null && <AlsoToday dashboard={dashboard} start={start} now={now} />}
          {start.kind !== "semester" && mods.status === "fulfilled" && <SemesterTiles modules={modules} />}

          {!(start.kind === "idle" && !start.hasCourses) && (
          <section aria-labelledby="new-course-heading" className="today-section today-new">
            <h2 id="new-course-heading">Learn any topic</h2>
            <p className="help">Outside your semester courses: tell us a topic and we build a course around it, starting with a short check.</p>
            <Link href="/courses/new" className="btn btn-secondary">
              Start a new course
            </Link>
          </section>
          )}
        </div>

        {dashboard !== null && hasCourses && <ProgressSide dashboard={dashboard} now={now} tzOffset={tzOffset} />}
      </div>
    </div>
  );
}
