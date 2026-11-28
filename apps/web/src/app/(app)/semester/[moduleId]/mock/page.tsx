import { getAuth, getDb, getMocks } from "@/lib/server";
import { getActiveMock, getLatestMockResult, getMasteryRecord, isEnrolledInModule, listExams, listModuleConcepts } from "@tutorio/db";
import { headers } from "next/headers";
import Link from "next/link";
import { redirect } from "next/navigation";
import "./mock.css";
import { startMockAction } from "./actions";

const SHORTAGE_COUNTS = ["eligible", "unverified", "proposed", "disputed", "diagram", "needs_tag"] as const;

export default async function MockEntryPage({ params, searchParams }: {
  params: Promise<{ moduleId: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { moduleId } = await params;
  const query = await searchParams;
  const session = await getAuth().api.getSession({ headers: await headers() });
  if (!session) redirect("/sign-in");
  if (!(await isEnrolledInModule(getDb(), session.user.id, moduleId))) redirect("/semester");

  const [active, topics, exams] = await Promise.all([
    getActiveMock(getDb(), session.user.id, moduleId),
    listModuleConcepts(getDb(), moduleId),
    listExams(getDb(), session.user.id),
  ]);
  const latest = await getLatestMockResult(getDb(), session.user.id, moduleId);
  const exam = exams.find(({ module }) => module.id === moduleId)?.exam;
  const shortage = query.shortage === undefined ? null : Number(query.shortage);
  const mastery = await Promise.all(topics.map(async (topic) => ({ topic, state: await getMasteryRecord(getDb(), session.user.id, topic.conceptId) })));

  return (
    <main className="mock-entry">
      <header className="mock-entry-head">
        <div><p className="eyebrow">Exam preparation</p><h1>Mock exams</h1></div>
        <Link className="btn btn-secondary" href="/semester/exams">All exams</Link>
      </header>
      <p className="mock-entry-lead">Sit a timed mock built from verified past questions, weighted by your course exam blueprint. Your answers save as you go. Hints and tutor help are unavailable until you finish.</p>
      <section className="mock-entry-card" aria-labelledby="readiness-heading">
        <h2 id="readiness-heading">Your readiness</h2>
        {latest ? <>
          <p>Latest mock readiness: <strong>{Math.round(latest.readiness.overall * 100)}%</strong></p>
          <ul>{latest.readiness.concepts.slice(0, 3).map((topic) => <li key={topic.conceptId}>{topic.label} · {Math.round(topic.readiness * 100)}%</li>)}</ul>
          <p>Readiness combines your mock performance and current mastery.</p>
        </> : <>
          <p>Readiness builds from mock performance and your current topic mastery.</p>
          <ul>{mastery.slice(0, 3).map(({ topic, state }) => <li key={topic.conceptId}>{topic.name}: {state?.state ?? "Not started"}</li>)}</ul>
        </>}
        {exam && <p>Confirmed exam: {exam.examAt.toLocaleDateString("en-NG", { timeZone: "Africa/Lagos", dateStyle: "medium" })}</p>}
      </section>
      {active && <section className="panel" aria-labelledby="resume-heading">
        <h2 id="resume-heading">Mock in progress</h2>
        <p>{active.exam.itemCount} questions · deadline {active.exam.deadlineAt.toLocaleString("en-NG", { timeZone: "Africa/Lagos" })}</p>
        <Link className="btn btn-primary" href={`/semester/${encodeURIComponent(moduleId)}/mock/${encodeURIComponent(active.exam.id)}`}>Resume mock</Link>
      </section>}
      {shortage !== null && <section role="status" className="panel warn">
        <h2>Not enough verified questions yet: {shortage} of 10</h2>
        <p>We need at least 10 visible, verified, servable questions before a mock can start.</p>
        <ul>{SHORTAGE_COUNTS.map((key) => <li key={key}>{key.replaceAll("_", " ")}: {query[key] ?? "0"}</li>)}</ul>
      </section>}
      {query.error && <p className="mock-error" role="alert">{query.error}</p>}
      {!active && <form action={startMockAction.bind(null, moduleId)}><button className="btn btn-primary btn-lg btn-block" type="submit">Start mock</button></form>}
      <section aria-labelledby="topics-heading"><h2 id="topics-heading">Topics in this module</h2>
        {topics.length ? <ul className="mock-module-list">{topics.map(({ conceptId, name, generation }) => <li key={conceptId}><span>{name}{generation === "pending" ? " · content preparing" : ""}</span></li>)}</ul> : <p>Topic readiness will appear when course topics are available.</p>}
      </section>
    </main>
  );
}
