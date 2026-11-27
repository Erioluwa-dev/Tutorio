import { headers } from "next/headers";
import { notFound, redirect } from "next/navigation";
import { getAssignment, listAssignmentItems, listAssignmentReviewQuestions } from "@tutorio/db";
import { getAuth, getDb, getQuestionPractice } from "@/lib/server";
import { AssignmentView } from "../assignment-view";
import "../assignments.css";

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

  return <AssignmentView moduleId={moduleId} assignment={assignment} drafts={drafts} items={items} views={views} />;
}
