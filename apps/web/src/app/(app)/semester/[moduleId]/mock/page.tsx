import { getAuth, getDb } from "@/lib/server";
import { getActiveMock, isEnrolledInModule, listModuleConcepts } from "@tutorio/db";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { startMockAction } from "./actions";

const SHORTAGE_COUNTS = ["eligible", "unverified", "proposed", "disputed", "diagram", "needs_tag"] as const;

export default async function MockEntryPage({
  params,
  searchParams,
}: {
  params: Promise<{ moduleId: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { moduleId } = await params;
  const query = await searchParams;
  const session = await getAuth().api.getSession({ headers: await headers() });
  if (!session) redirect("/sign-in");
  if (!(await isEnrolledInModule(getDb(), session.user.id, moduleId))) redirect("/semester");

  const active = await getActiveMock(getDb(), session.user.id, moduleId);
  const topics = await listModuleConcepts(getDb(), moduleId);
  const shortage = query.shortage === undefined ? null : Number(query.shortage);

  return (
    <div className="wide-page">
      <p><a className="btn btn-quiet" href={`/semester/${encodeURIComponent(moduleId)}`}>Back to module</a></p>
      <h1>Timed mock exam</h1>
      <p>Questions are selected from verified past papers and weighted by the exam blueprint. Your answers are saved as you go. Hints and explanations are unavailable during a mock.</p>
      {active && (
        <section className="panel">
          <h2>Mock in progress</h2>
          <p>{active.exam.itemCount} questions · ends {active.exam.deadlineAt.toLocaleString("en-NG", { timeZone: "Africa/Lagos" })}</p>
          <a className="btn btn-primary" href={`/semester/${encodeURIComponent(moduleId)}/mock/${encodeURIComponent(active.exam.id)}`}>Resume mock</a>
        </section>
      )}
      {shortage !== null && (
        <section role="status" className="panel warn">
          <h2>Not enough verified questions yet: {shortage} of 10</h2>
          <p>We need at least 10 visible, verified, servable questions before a mock can start.</p>
          <ul>{SHORTAGE_COUNTS.map((key) => <li key={key}>{key}: {query[key] ?? "0"}</li>)}</ul>
        </section>
      )}
      {query.error && <p role="alert">{query.error}</p>}
      {!active && (
        <form action={startMockAction.bind(null, moduleId)}>
          <button className="btn btn-primary" type="submit">Start mock</button>
        </form>
      )}
      <section className="panel">
        <h2>Topics in this module</h2>
        <p>{topics.length} topics contribute to your mock weighting.</p>
      </section>
    </div>
  );
}
