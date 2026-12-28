import Link from "next/link";
import type { Dashboard, DashboardCourse, DashboardDueReview, DropStep } from "@tutorio/learning";
import { Icon } from "../_components/row-icons";
import { StartReviewForm } from "../_components/start-review-form";
import { StartSessionForm } from "../_components/start-session-form";

/** An enrolled module as Today needs it: where it links and how many files the student keeps there. */
export interface TodayModule {
  id: string;
  code: string;
  title: string;
  units: number | null;
  files: number;
}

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
const plural = (n: number, one: string, many: string): string => `${String(n)} ${n === 1 ? one : many}`;

export function daysLeft(course: Pick<DashboardCourse, "targetDate">, now: number): string | null {
  if (course.targetDate === null) return null;
  const days = Math.ceil((Date.parse(course.targetDate) - now) / 86_400_000);
  if (days < 0) return `target date ${day(course.targetDate)} has passed`;
  if (days === 0) return "target date is today";
  return `${String(days)} ${days === 1 ? "day" : "days"} to your target date`;
}

/** The one thing Today puts first. Every case comes from data the dashboard and enrolments already hold. */
export type StartHere =
  | { kind: "review"; courseId: string; courseTitle: string; concepts: string[] }
  | { kind: "resume"; sessionId: string; heading: string; courseTitle: string | null; reason: string }
  | { kind: "step"; courseId: string; conceptId: string; heading: string; courseTitle: string | null; reason: string }
  | { kind: "drop"; moduleId: string; dropId: string; title: string; conceptName: string; overlay: boolean }
  | { kind: "semester" }
  | { kind: "upload"; module: TodayModule }
  | { kind: "idle"; everyConceptDone: boolean; hasCourses: boolean };

/**
 * Reviews first (the policy puts them before new material), then the stored recommendation, exactly as the dashboard
 * did before. Without a topic course to work on, it points at the semester: set it up, or add files to the first
 * enrolled course that has none.
 *
 * A class with something left to learn (CD-006) is offered only when nothing above has claimed the card: it never
 * outranks a due review, a prerequisite offer, the stored recommendation or an open session. It is added after them
 * rather than inside the recommendation policy, so the course policy and its tests are untouched.
 */
export function pickStartHere(dashboard: Dashboard | null, modules: readonly TodayModule[], dropStep: DropStep | null = null): StartHere {
  if (dashboard !== null) {
    const due = dashboard.dueReviews;
    if (due.length > 0) {
      const first = due[0] as DashboardDueReview;
      const same = due.filter((d) => d.courseId === first.courseId);
      return { kind: "review", courseId: first.courseId, courseTitle: first.courseTitle, concepts: same.map((d) => d.conceptName) };
    }
    const offer = dashboard.resumableSessions.find((s) => s.externalPrerequisitePending === true);
    if (offer !== undefined) return {
      kind: "resume", sessionId: offer.sessionId, heading: `Continue ${offer.conceptName}`, courseTitle: offer.courseTitle,
      reason: "Your course has a prerequisite to consider.",
    };
    const rec = dashboard.nextRecommendedAction;
    if (rec !== null && rec.action !== "complete") {
      const heading = `${ACTIONS[rec.action] ?? "Continue with"} ${rec.conceptName}`;
      const resumable = dashboard.resumableSessions.find((s) => s.sessionId === rec.sessionId);
      if (resumable) return { kind: "resume", sessionId: resumable.sessionId, heading, courseTitle: rec.courseTitle, reason: rec.reason };
      const course =
        dashboard.courses.find((c) => c.courseId === rec.courseId) ??
        dashboard.courses.find((c) => c.mastery.some((m) => m.conceptId === rec.conceptId)) ??
        dashboard.courses[0];
      if (course) return { kind: "step", courseId: course.courseId, conceptId: rec.conceptId, heading, courseTitle: rec.courseTitle, reason: rec.reason };
    }
    // No stored recommendation yet (for example, straight after a course starts), but a session is open: pick it up.
    const open = dashboard.resumableSessions[0];
    if (open !== undefined) {
      const heading = open.mode === "review" ? `Review: ${open.courseTitle}` : `Continue ${open.conceptName}`;
      return { kind: "resume", sessionId: open.sessionId, heading, courseTitle: open.courseTitle, reason: `You have a session ${open.status === "PAUSED" ? "paused" : "in progress"} from ${open.startedAt.slice(0, 10)}. It picks up where you stopped.` };
    }
  }
  if (dropStep !== null) {
    return { kind: "drop", moduleId: dropStep.moduleId, dropId: dropStep.dropId, title: dropStep.title, conceptName: dropStep.next.name, overlay: dropStep.next.kind === "overlay" };
  }
  const hasCourses = dashboard !== null && dashboard.courses.length > 0;
  if (!hasCourses) {
    if (modules.length === 0) return { kind: "semester" };
    const empty = modules.find((m) => m.files === 0);
    if (empty) return { kind: "upload", module: empty };
  }
  return { kind: "idle", hasCourses, everyConceptDone: dashboard !== null && dashboard.courses.every((c) => c.mastery.every((m) => done(m.state))) };
}

/** The forest "Start here" card, with one accent button that starts the action. */
export function StartHereCard({ start }: { start: StartHere }) {
  const kicker = (badge?: string) => (
    <div className="today-kicker">
      <span className="highlight-kicker">Start here</span>
      {badge !== undefined && <span className="mint-badge">{badge}</span>}
    </div>
  );
  switch (start.kind) {
    case "review": {
      const n = start.concepts.length;
      return (
        <section className="highlight-card today-start" aria-labelledby="start-heading">
          {kicker(plural(n, "review due", "reviews due"))}
          <h2 id="start-heading">Review {n === 1 ? start.concepts[0] : `${String(n)} concepts`}</h2>
          <p>
            You earned {n === 1 ? "this" : "these"} a while ago in {start.courseTitle}. A short check shows it has stuck, and passing it moves the next check further away.
          </p>
          <div className="today-start-actions">
            <StartReviewForm courseId={start.courseId} label="Start review" className="btn btn-accent" />
            <Link className="btn btn-secondary" href="/review">
              All reviews
            </Link>
          </div>
        </section>
      );
    }
    case "resume":
    case "step":
      return (
        <section className="highlight-card today-start" aria-labelledby="start-heading">
          {kicker(start.courseTitle ?? undefined)}
          <h2 id="start-heading">{start.heading}</h2>
          <p>{start.reason}</p>
          <div className="today-start-actions">
            {start.kind === "resume" ? (
              <Link className="btn btn-accent" href={`/learn/${start.sessionId}`}>
                Resume session
              </Link>
            ) : (
              <StartSessionForm courseId={start.courseId} conceptId={start.conceptId} label="Start this step" className="btn btn-accent" />
            )}
          </div>
        </section>
      );
    case "drop":
      return (
        <section className="highlight-card today-start" aria-labelledby="start-heading">
          {kicker("Your class")}
          <h2 id="start-heading">Continue your {start.title} class</h2>
          <p>
            Next up: {start.conceptName}. {start.overlay ? "This is an extra topic you added from the class." : "It comes from what the class covered."}
          </p>
          <div className="today-start-actions">
            <Link className="btn btn-accent" href={`/semester/${start.moduleId}/drops/${start.dropId}`}>
              Continue the class
            </Link>
          </div>
        </section>
      );
    case "semester":
      return (
        <section className="highlight-card today-start" aria-labelledby="start-heading">
          {kicker()}
          <h2 id="start-heading">Set up your semester</h2>
          <p>Pick your courses for UNILAG Computer Science, 100 level, first semester. Then add your notes, course outlines and past papers to each one.</p>
          <div className="today-start-actions">
            <Link className="btn btn-accent" href="/semester">
              Set up my semester
            </Link>
          </div>
        </section>
      );
    case "upload":
      return (
        <section className="highlight-card today-start" aria-labelledby="start-heading">
          {kicker(start.module.code)}
          <h2 id="start-heading">Add your files for {start.module.title}</h2>
          <p>Upload lecture notes, the course outline or past papers for {start.module.code}. They stay private to you.</p>
          <div className="today-start-actions">
            <Link className="btn btn-accent" href={`/semester/${start.module.id}#upload`}>
              Add files to {start.module.code}
            </Link>
          </div>
        </section>
      );
    case "idle":
      return (
        <section className="highlight-card today-start" aria-labelledby="start-heading">
          {kicker()}
          <h2 id="start-heading">{start.hasCourses && start.everyConceptDone ? "You are all caught up" : "Nothing is waiting for you"}</h2>
          <p>
            {!start.hasCourses
              ? "Your course files are saved. To practise now, start a topic course."
              : start.everyConceptDone
                ? "Every concept in your courses is proficient or mastered, and no reviews are due. Reviews will appear here when they are."
                : "Open a course below to choose what to work on."}
          </p>
          {!start.hasCourses && (
            <div className="today-start-actions">
              <Link className="btn btn-accent" href="/courses/new">
                Start a new course
              </Link>
            </div>
          )}
        </section>
      );
  }
}

/**
 * "Also today": open sessions, due reviews and the student's topic courses, each a whole-row target. The review or
 * session already featured in Start here is left out, so nothing appears twice.
 */
export function AlsoToday({ dashboard, start, now }: { dashboard: Dashboard; start: StartHere; now: number }) {
  const sessions = dashboard.resumableSessions.filter((s) => !(start.kind === "resume" && s.sessionId === start.sessionId));
  const reviewCourses = [...new Set(dashboard.dueReviews.map((d) => d.courseId))].filter((id) => !(start.kind === "review" && id === start.courseId));
  if (sessions.length === 0 && reviewCourses.length === 0 && dashboard.courses.length === 0) return null;
  return (
    <section aria-labelledby="also-heading" className="today-section">
      <h2 id="also-heading">Also today</h2>
      <ul className="today-rows">
        {sessions.map((s) => (
          <li key={s.sessionId}>
            <Link href={`/learn/${s.sessionId}`} className="row-link">
              <span className="row-link-icon">
                <Icon name="play" />
              </span>
              <span className="row-link-body">
                <span className="row-link-title">{s.mode === "review" ? `Review: ${s.courseTitle}` : s.conceptName}</span>
                <span className="row-link-meta">
                  {s.courseTitle} · {s.status === "PAUSED" ? "paused" : "in progress"}, started {day(s.startedAt)}
                </span>
              </span>
              <span className="row-link-action">Resume</span>
            </Link>
          </li>
        ))}
        {reviewCourses.map((courseId) => {
          const mine = dashboard.dueReviews.filter((d) => d.courseId === courseId);
          const first = mine[0] as DashboardDueReview;
          return (
            <li key={`review-${courseId}`}>
              <StartReviewForm courseId={courseId} label={`Start review (${String(mine.length)})`} className="row-link">
                <span className="row-link-icon">
                  <Icon name="review" />
                </span>
                <span className="row-link-body">
                  <span className="row-link-title">Review {mine.length === 1 ? first.conceptName : `${String(mine.length)} concepts`}</span>
                  <span className="row-link-meta">
                    {first.courseTitle}
                    {first.dueAt !== null ? ` · due since ${day(first.dueAt)}` : ""}
                  </span>
                </span>
                <span className="row-link-action">Start review</span>
              </StartReviewForm>
            </li>
          );
        })}
        {dashboard.courses.map((c) => {
          const finished = c.mastery.filter((m) => done(m.state)).length;
          const left = daysLeft(c, now);
          return (
            <li key={c.courseId}>
              <Link href={`/courses/${c.courseId}`} className="row-link">
                <span className="row-link-icon">
                  <Icon name="book" />
                </span>
                <span className="row-link-body">
                  <span className="row-link-title">{c.title}</span>
                  <span className="row-link-meta">
                    {finished} of {c.mastery.length} concepts proficient or mastered{left !== null ? ` · ${left}` : ""}
                  </span>
                </span>
                <Icon name="chevron" className="row-link-chevron" />
              </Link>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

/** The enrolled modules as compact tiles, each opening its course page. */
export function SemesterTiles({ modules }: { modules: readonly TodayModule[] }) {
  return (
    <section aria-labelledby="semester-tiles-heading" className="today-section">
      <div className="today-section-head">
        <h2 id="semester-tiles-heading">Your semester</h2>
        <Link href="/semester" className="btn btn-secondary btn-sm">
          My semester
        </Link>
      </div>
      {modules.length === 0 ? (
        <Link href="/semester" className="row-link">
          <span className="row-link-icon">
            <Icon name="calendar" />
          </span>
          <span className="row-link-body">
            <span className="row-link-title">Pick your courses</span>
            <span className="row-link-meta">UNILAG Computer Science, 100 level, first semester</span>
          </span>
          <Icon name="chevron" className="row-link-chevron" />
        </Link>
      ) : (
        <ul className="today-tiles">
          {modules.map((m) => (
            <li key={m.id}>
              <Link href={`/semester/${m.id}`} className="row-link today-tile">
                <span className="today-tile-code">{m.code}</span>
                <span className="today-tile-title">{m.title}</span>
                <span className="today-tile-meta">{m.files === 0 ? "No files yet" : plural(m.files, "file", "files")}</span>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
