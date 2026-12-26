import Link from "next/link";
import type { Streak } from "@tutorio/core";
import type { DashboardCourse } from "@tutorio/learning";
import { PasswordForm, ProfileForm } from "./forms";
import { SignOutRow, ThemeRow } from "./setting-rows";
import { ThinkingLevelRow, type ThinkingLevel } from "./thinking-level";

/** A topic course with the share of its concepts at proficient or better, exactly as Today counts it. */
export interface CourseProgress {
  courseId: string;
  title: string;
  done: number;
  total: number;
}

/** An enrolled semester module. Modules have no mastery yet (E-004), so they only ever read "Not started". */
export interface ModuleProgress {
  moduleId: string;
  code: string;
  title: string;
}

export interface MeData {
  user: { name: string; email: string };
  /** Null when the dashboard could not be loaded; the page then says so instead of showing empty progress. */
  progress: { streak: Streak; courses: CourseProgress[] } | null;
  modules: ModuleProgress[];
  /** Open items in the admin review queue, or null for anyone not on ADMIN_EMAILS. */
  adminOpenItems: number | null;
  /** The saved thinking level (A-004); Auto until the student chooses. */
  thinkingLevel: ThinkingLevel;
  showKeyReview?: boolean;
}

const done = (s: string): boolean => s === "PROFICIENT" || s === "MASTERED";

export function courseProgress(courses: readonly DashboardCourse[]): CourseProgress[] {
  return courses.map((c) => ({ courseId: c.courseId, title: c.title, done: c.mastery.filter((m) => done(m.state)).length, total: c.mastery.length }));
}

/** Everything the admin queue holds open: reported and flagged questions, text reports and pending fact checks. */
export function openQueueItems(o: { reportedQuestions: number; contentReports: number; flaggedQuestions: number; pendingReviews: number }): number {
  return o.reportedQuestions + o.contentReports + o.flaggedQuestions + o.pendingReviews;
}

function initial(name: string): string {
  return (name.trim()[0] ?? "?").toUpperCase();
}

function Chevron() {
  return (
    <svg className="row-link-chevron" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="m9 6 6 6-6 6" />
    </svg>
  );
}

function ProgressSection({ progress, modules }: Pick<MeData, "progress" | "modules">) {
  const courses = progress?.courses ?? [];
  const empty = progress !== null && courses.length === 0 && modules.length === 0;
  return (
    <section aria-labelledby="progress-heading" className="me-section">
      <h2 id="progress-heading">Your progress</h2>
      {progress === null && (
        <p role="alert" className="panel danger">
          We could not load your progress just now. It is saved; reload the page in a moment to see it.
        </p>
      )}
      {empty ? (
        <p className="muted">No courses yet. Pick your semester courses or start a topic to see progress here.</p>
      ) : (
        <ul className="me-progress">
          {courses.map((c) => {
            const pct = c.total === 0 ? 0 : Math.round((c.done / c.total) * 100);
            return (
              <li key={c.courseId}>
                <Link className="row-link" href={`/courses/${c.courseId}`}>
                  <span className="row-link-body">
                    <span className="row-link-title">{c.title}</span>
                    <span className="me-meter" aria-hidden="true">
                      <span style={{ width: `${String(pct)}%` }} />
                    </span>
                    <span className="row-link-meta">
                      {c.done} of {c.total} concepts proficient or mastered
                    </span>
                  </span>
                  <Chevron />
                </Link>
              </li>
            );
          })}
          {modules.map((m) => (
            <li key={m.moduleId}>
              <Link className="row-link" href={`/semester/${m.moduleId}`}>
                <span className="row-link-body">
                  <span className="row-link-title">
                    <span className="module-code">{m.code}</span> {m.title}
                  </span>
                  <span className="row-link-meta">Not started</span>
                </span>
                <Chevron />
              </Link>
            </li>
          ))}
        </ul>
      )}
      <Link className="btn btn-secondary btn-sm me-all" href="/semester">
        See every course
      </Link>
    </section>
  );
}

/** "Me" (/settings): who you are, your progress, the admin queue for reviewers, and your settings as rows. */
export function MeView({ user, progress, modules, adminOpenItems, thinkingLevel, showKeyReview = false }: MeData) {
  const streak = progress?.streak.current ?? 0;
  return (
    <div className="me">
      <header className="me-head">
        <span className="me-initial" aria-hidden="true">
          {initial(user.name)}
        </span>
        <div className="me-who">
          <h1>{user.name}</h1>
          <p className="me-email">{user.email}</p>
        </div>
        {streak > 0 && <p className="me-streak">{streak}-day streak</p>}
      </header>

      <ProgressSection progress={progress} modules={modules} />

      {adminOpenItems !== null && (
        <Link className="row-link me-admin" href="/admin">
          <span className="row-link-body">
            <span className="row-link-title">Review queue</span>
            <span className="row-link-meta">
              You&apos;re an admin · {adminOpenItems === 0 ? "nothing waiting" : `${String(adminOpenItems)} ${adminOpenItems === 1 ? "item" : "items"} waiting`}
            </span>
          </span>
          <span className="me-admin-open" aria-hidden="true">
            Open
          </span>
        </Link>
      )}

      <section aria-labelledby="thinking-heading" className="me-section">
        <h2 id="thinking-heading">Thinking level</h2>
        <ThinkingLevelRow level={thinkingLevel} />
      </section>

      {showKeyReview && <Link className="row-link me-admin" href="/admin/keys" prefetch={false}>Answer key review</Link>}

      <section aria-labelledby="settings-heading" className="me-section">
        <h2 id="settings-heading">Settings</h2>
        <ul className="me-list">
          <li>
            <details className="me-setting">
              <summary className="me-row">
                <span className="me-row-label">Name</span>
                <span className="me-row-value">{user.name}</span>
                <Chevron />
              </summary>
              <div className="me-setting-body">
                <ProfileForm name={user.name} />
              </div>
            </details>
          </li>
          <li>
            <details className="me-setting">
              <summary className="me-row">
                <span className="me-row-label">Password</span>
                <span className="me-row-value">Change</span>
                <Chevron />
              </summary>
              <div className="me-setting-body">
                <PasswordForm />
              </div>
            </details>
          </li>
          <li>
            <ThemeRow />
          </li>
          <li>
            <Link className="row-link" href="/settings/credits">
              <span className="row-link-body">
                <span className="row-link-title">Credits</span>
                <span className="row-link-meta">What you have left, and when more free up</span>
              </span>
              <Chevron />
            </Link>
          </li>
          {/* Assignment help (E-013) gets its own row here once assignment modes exist. */}
          <li>
            <SignOutRow />
          </li>
        </ul>
      </section>
    </div>
  );
}
