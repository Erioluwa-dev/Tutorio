import Link from "next/link";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { loadSemesterPlan } from "../../dashboard/_backend/semester-plan";
import { getAuth, getDb, getModules } from "@/lib/server";
import { getLatestMockResult, listModuleConcepts } from "@tutorio/db";
import { ExamDates } from "../_backend/exam-dates";
import "./exams.css";

export const dynamic = "force-dynamic";

const examDate = (date: Date) => date.toLocaleString("en-NG", { timeZone: "Africa/Lagos", dateStyle: "medium", timeStyle: "short" });

export default async function ExamsPage({ searchParams }: { searchParams: Promise<{ examError?: string }> }) {
  const session = await getAuth().api.getSession({ headers: await headers() });
  if (!session) redirect("/sign-in");
  const now = new Date();
  const [{ enrolments, exams, ranked }, params] = await Promise.all([
    loadSemesterPlan(getDb(), getModules(), session.user.id, now),
    searchParams,
  ]);
  const enrolledIds = new Set(enrolments.map(({ module }) => module.id));
  const confirmed = exams.filter(({ module }) => enrolledIds.has(module.id));
  const upcoming = confirmed.filter(({ exam }) => exam.examAt.getTime() > now.getTime());
  const past = confirmed.filter(({ exam }) => exam.examAt.getTime() <= now.getTime());
  const focusByModule = new Map<string, (typeof ranked)[number]>();
  for (const pick of ranked) if (!focusByModule.has(pick.moduleId)) focusByModule.set(pick.moduleId, pick);
  const mockModules = await Promise.all(enrolments.map(async ({ module }) => {
    const [topics, latest] = await Promise.all([listModuleConcepts(getDb(), module.id), getLatestMockResult(getDb(), session.user.id, module.id)]);
    return { module, topics, latest };
  }));
  const [nextExam, ...otherUpcoming] = upcoming;
  const nextFocus = nextExam === undefined ? undefined : focusByModule.get(nextExam.module.id);

  return (
    <div className="exams-page">
      <header className="exams-head">
        <div>
          <p className="eyebrow">First semester exams</p>
          <h1 id="exams-heading" tabIndex={-1}>Exams</h1>
        </div>
        <Link href="#exam-dates-heading" className="btn btn-secondary">Update timetable</Link>
      </header>

      {nextExam !== undefined ? (
        <section className="exams-next" aria-labelledby="next-exam-heading">
          <p className="highlight-kicker">Next confirmed exam</p>
          <h2 id="next-exam-heading">{nextExam.module.code} · {nextExam.module.title}</h2>
          <p>{examDate(nextExam.exam.examAt)} · Lagos time</p>
          {nextFocus !== undefined ? (
            <p className="exams-focus">Study plan: focus on {nextFocus.conceptName}.</p>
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

      {otherUpcoming.length > 0 && (
        <section className="exams-list" aria-labelledby="confirmed-heading">
          <h2 id="confirmed-heading">Confirmed exams</h2>
          <ul>
            {otherUpcoming.map(({ module, exam }) => {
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
          <div className="exams-course"><strong>{module.code}</strong><span>{examDate(exam.examAt)} · Lagos time</span></div>
        </li>)}</ul>
      </section>}

      <section className="exams-list" aria-labelledby="mock-entry-heading">
        <h2 id="mock-entry-heading">Mock exams and readiness</h2>
        {mockModules.length ? <ul>{mockModules.map(({ module, topics, latest }) => <li key={module.id}>
          <div className="exams-course"><strong>{module.code} · {module.title}</strong>
            <span>{latest ? `Latest mock readiness: ${String(Math.round(latest.readiness.overall * 100))}%` : `${String(topics.length)} topics · readiness will build after your first mock`}</span>
            {latest?.plan.topics[0] && <span>Study next: {latest.plan.topics[0].label}</span>}
          </div>
          <Link className="btn btn-secondary" href={`/semester/${encodeURIComponent(module.id)}/mock`}>Open mock exams</Link>
        </li>)}</ul> : <p>Enrol in a module to see mock exams and readiness.</p>}
      </section>

      <div className="exams-date-controls">
        <ExamDates userId={session.user.id} modules={enrolments.map(({ module }) => ({ id: module.id, code: module.code }))} error={params.examError === "1"} returnTo="/semester/exams" />
      </div>
    </div>
  );
}
