import Link from "next/link";
import { listModuleConceptNames } from "@tutorio/db";
import { getAssignments, getDb } from "@/lib/server";
import { createAssignmentAction } from "../assignments/actions";

export async function AssignmentsSection({ moduleId, userId }: { moduleId: string; userId: string }) {
  const [result, concepts] = await Promise.all([getAssignments().list(userId, moduleId), listModuleConceptNames(getDb(), moduleId)]);
  if (!result.ok) return null;
  return <section className="panel" aria-labelledby="assignments-title">
    <h2 id="assignments-title">Assignments</h2>
    {result.value.length === 0 ? <p>No assignments yet.</p> : <ul>{result.value.map((assignment) => <li key={assignment.id}><Link href={`/semester/${moduleId}/assignments/${assignment.id}`}>{assignment.title}</Link> · {assignment.status}</li>)}</ul>}
    <details><summary className="btn btn-secondary">Add a typed question</summary>
      <form action={createAssignmentAction.bind(null, moduleId)}>
        <label>Assignment title<input name="title" required maxLength={120} /></label>
        <label>Question<textarea name="prompt" required maxLength={12000} aria-describedby="assignment-question-format" /></label>
        <p id="assignment-question-format">Separate questions with a blank line.</p>
        <label>Topic<select name="conceptId" required>{concepts.map((concept) => <option value={concept.id} key={concept.id}>{concept.name}</option>)}</select></label>
        <button className="btn btn-primary" type="submit">Create assignment</button>
      </form>
    </details>
  </section>;
}
