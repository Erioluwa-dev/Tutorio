import Link from "next/link";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { listEnrolments, listExams } from "@tutorio/db";
import { loadSemesterPlan } from "../../dashboard/_backend/semester-plan";
import { getAuth, getDb, getModules } from "@/lib/server";
import { ExamDates } from "../_backend/exam-dates";
import "./exams.css";

export const dynamic = "force-dynamic";

const examDate = (date: Date) => date.toLocaleString("en-NG", { timeZone: "Africa/Lagos", dateStyle: "medium", timeStyle: "short" });

export default async function ExamsPage({ searchParams }: { searchParams: Promise<{ examError?: string }> }) {
  const session = await getAuth().api.getSession({ headers: await headers() });
  if (!session) redirect("/sign-in");
  const db = getDb();
  const [enrolments, exams, params] = await Promise.all([
    listEnrolments(db, session.user.id),
    listExams(db, session.user.id),
    searchParams,
  ]);
  const enrolledIds = new Set(enrolments.map(({ module }) => module.id));
  const confirmed = exams.filter(({ module }) => enrolledIds.has(module.id));
  const now = new Date();
  const upcoming = confirmed.filter(({ exam }) => exam.examAt.getTime() > now.getTime());
  const past = confirmed.filter(({ exam }) => exam.examAt.getTime() <= now.getTime());
  const ranked = (await loadSemesterPlan(db, getModules(), session.user.id, now)).ranked;
  const focusByModule = new Map<string, (typeof ranked)[number]>();
  for (const pick of ranked) if (!focusByModule.has(pick.moduleId)) focusByModule.set(pick.moduleId, pick);

  return (
    <div className="exams-page">
      <header className="exams-head">
        <div>
          <p className="eyebrow">First semester exams</p>
          <h1 id="exams-heading" tabIndex={-1}>Exams</h1>
        </div>
        <Link href="#exam-dates-heading" className="btn btn-secondary">Update timetable</Link>
      </header>

      {upcoming.length > 0 ? (
        <section className="exams-next" aria-labelledby="next-exam-heading">
          <p className="highlight-kicker">Next confirmed exam</p>
          <h2 id="next-exam-heading">{upcoming[0]?.module.code} · {upcoming[0]?.module.title}</h2>
          <p>{upcoming[0] ? examDate(upcoming[0].exam.examAt) : ""} · Lagos time</p>
          {focusByModule.get(upcoming[0]?.module.id ?? "") ? (
            <p className="exams-focus">Study plan: focus on {focusByModule.get(upcoming[0]?.module.id ?? "")?.conceptName}.</p>
          ) : <p className="exams-focus">Your study plan will appear when course progress is available.</p>}
        </section>
      ) : confirmed.length === 0 ? (
        <section className="exams-empty" aria-labelledby="no-exam-heading">
          <h2 id="no-exam-heading">No confirmed exam dates yet</h2>
          <p>Add a date yourself or confirm a timetable suggestion below. Suggestions do not become active until you confirm them.</p>
        </section>
      ) : (
        <section className="exams-empty" aria-labelledby="no-upcoming-heading">
          <h2 id="no-upcoming-heading">No upcoming confirmed exams</h2>
          <p>Past dates are shown below. Add a new date or confirm a timetable suggestion to update your plan.</p>
        </section>
      )}

      {upcoming.length > 1 && (
        <section className="exams-list" aria-labelledby="confirmed-heading">
          <h2 id="confirmed-heading">Confirmed exams</h2>
          <ul>
            {upcoming.slice(1).map(({ module, exam }) => {
              const focus = focusByModule.get(module.id);
              return <li key={module.id}>
                <div className="exams-date"><span>{new Intl.DateTimeFormat("en-NG", { timeZone: "Africa/Lagos", month: "short" }).format(exam.examAt)}</span><strong>{new Intl.DateTimeFormat("en-NG", { timeZone: "Africa/Lagos", day: "numeric" }).format(exam.examAt)}</strong></div>
                <div className="exams-course"><strong>{module.code}</strong><span>{examDate(exam.examAt)} · Lagos time</span>{focus && <span>Study next: {focus.conceptName}</span>}</div>
              </li>;
            })}
          </ul>
        </section>
      )}

      {past.length > 0 && <section className="exams-list exams-past" aria-labelledby="past-heading">
        <h2 id="past-heading">Past exams</h2>
        <ul>{past.map(({ module, exam }) => <li key={module.id}>
          <div className="exams-date"><span>{new Intl.DateTimeFormat("en-NG", { timeZone: "Africa/Lagos", month: "short" }).format(exam.examAt)}</span><strong>{new Intl.DateTimeFormat("en-NG", { timeZone: "Africa/Lagos", day: "numeric" }).format(exam.examAt)}</strong></div>
          <div className="exams-course"><strong>{module.code}</strong><span>{examDate(exam.examAt)} · Lagos time · Passed</span></div>
        </li>)}</ul>
      </section>}

      <div className="exams-date-controls">
        <ExamDates userId={session.user.id} modules={enrolments.map(({ module }) => ({ id: module.id, code: module.code }))} error={params.examError === "1"} returnTo="/semester/exams" />
      </div>
    </div>
  );
}
