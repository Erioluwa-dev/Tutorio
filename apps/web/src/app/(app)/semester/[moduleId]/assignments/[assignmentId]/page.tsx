import { headers } from "next/headers";
import { notFound, redirect } from "next/navigation";
import { getAssignment, listAssignmentItems, listAssignmentReviewQuestions } from "@tutorio/db";
import { getAuth, getDb, getQuestionPractice } from "@/lib/server";
import { confirmAssignmentAction, saveAssignmentModeAction } from "../actions";
import { AssignmentQuestion } from "../_backend/assignment-question";

export const dynamic = "force-dynamic";

export default async function AssignmentPage({ params }: { params: Promise<{ moduleId: string; assignmentId: string }> }) {
  const { moduleId, assignmentId } = await params;
  const session = await getAuth().api.getSession({ headers: await headers() });
  if (!session) redirect("/sign-in");
  const assignment = await getAssignment(getDb(), session.user.id, assignmentId);
  if (assignment === null || assignment.moduleId !== moduleId) notFound();
  const drafts = assignment.status === "review" ? await listAssignmentReviewQuestions(getDb(), session.user.id, assignmentId) : [];
  const items = assignment.status === "ready" ? await listAssignmentItems(getDb(), session.user.id, assignmentId) : [];
  const views = await Promise.all(items.map((item) => getQuestionPractice().view(session.user.id, item.questionId)));

  return <main className="module-page">
    <a className="btn btn-quiet" href={`/semester/${moduleId}`}>Back to module</a>
    <h1>{assignment.title}</h1>
    {assignment.status === "review" && <><p>Review your questions before you start.</p><ol>{drafts.map((draft) => <li key={draft.questionId}><p>{draft.prompt}</p>{draft.options?.map((option) => <p key={option.id}>{option.id}. {option.text}</p>)}</li>)}</ol><form action={confirmAssignmentAction.bind(null, moduleId, assignmentId)}><button className="btn btn-primary" type="submit">Confirm assignment</button></form></>}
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
      const solution = item.workedSolution;
      const currentSolution = solution !== null && solution.keyStatus === view.value.keyStatus && solution.keyVersion === item.keyVersion;
      return <li key={`${item.id}:${String(item.keyVersion)}`}><AssignmentQuestion moduleId={moduleId} assignmentId={assignmentId} questionId={item.questionId} prompt={view.value.prompt} options={view.value.options} helpMode={assignment.mode === "help"} helpAlreadyViewed={item.helpViewedAt !== null} initialSolution={assignment.mode === "help" && currentSolution ? { ok: true, value: solution } : null} /></li>;
    })}</ol>
  </main>;
}
