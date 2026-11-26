import { headers } from "next/headers";
import { notFound, redirect } from "next/navigation";
import { getAssignment, listAssignmentItems } from "@tutorio/db";
import { getAssignments, getAuth, getDb, getQuestionPractice } from "@/lib/server";
import { confirmAssignmentAction, saveAssignmentModeAction } from "../actions";
import { AssignmentQuestion } from "../_backend/assignment-question";

export const dynamic = "force-dynamic";

export default async function AssignmentPage({ params }: { params: Promise<{ moduleId: string; assignmentId: string }> }) {
  const { moduleId, assignmentId } = await params;
  const session = await getAuth().api.getSession({ headers: await headers() });
  if (!session) redirect("/sign-in");
  const assignment = await getAssignment(getDb(), session.user.id, assignmentId);
  if (assignment === null || assignment.moduleId !== moduleId) notFound();
  const items = await listAssignmentItems(getDb(), session.user.id, assignmentId);
  const views = await Promise.all(items.map((item) => getQuestionPractice().view(session.user.id, item.questionId)));
  const solutions = assignment.mode === "help" ? await Promise.all(items.map(async (item) => {
    if (item.helpViewedAt === null) return null;
    const solution = await getAssignments().workedSolution(session.user.id, assignmentId, item.questionId);
    return solution.ok ? { ok: true as const, value: solution.value } : { ok: false as const, message: solution.error.message };
  })) : items.map(() => null);
  return <main className="module-page">
    <a href={`/semester/${moduleId}`}>Back to module</a>
    <h1>{assignment.title}</h1>
    {assignment.status === "review" && <><p>Review your question. Confirm it when it is ready for practice.</p><form action={confirmAssignmentAction.bind(null, moduleId, assignmentId)}><button className="btn btn-primary" type="submit">Confirm assignment</button></form></>}
    {assignment.status === "ready" && <>
      <p>Mode: {assignment.mode === "guided" ? "Guided" : "Help"}</p>
      <form action={saveAssignmentModeAction.bind(null, moduleId, assignmentId)}>
        <label htmlFor="assignment-mode">Practice mode</label>
        <select id="assignment-mode" name="mode" defaultValue={assignment.mode}><option value="guided">Guided</option><option value="help">Help</option></select>
        <button className="btn btn-secondary" type="submit">Save mode</button>
      </form>
      {assignment.mode === "help" && <p>{"Help shows a full worked solution. It's recorded as assisted, so it won't raise your mastery."}</p>}
    </>}
    <ol>{views.map((view, i) => {
      const item = items[i];
      if (item === undefined || !view.ok) return null;
      return <li key={item.id}><AssignmentQuestion moduleId={moduleId} assignmentId={assignmentId} questionId={item.questionId} prompt={view.value.prompt} helpMode={assignment.mode === "help"} helpAlreadyViewed={item.helpViewedAt !== null} initialSolution={solutions[i] ?? null} /></li>;
    })}</ol>
  </main>;
}
