import { headers } from "next/headers";
import { notFound, redirect } from "next/navigation";
import { getAuth, getQuestionPractice } from "@/lib/server";
import { BackButton } from "../../../../../_components/row-icons";
import { KeyStatusBadge } from "../../../../../_backend/key-status-badge";
import { PracticeForm } from "../../_backend/practice-form";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

/** Practise one confirmed past question. The key is never sent to the page; the result shows it after an answer when it may be shown. */
export default async function PracticePage({ params }: { params: Promise<{ moduleId: string; questionId: string }> }) {
  const { moduleId, questionId } = await params;
  const session = await getAuth().api.getSession({ headers: await headers() });
  if (!session) redirect("/sign-in");
  const result = await getQuestionPractice().view(session.user.id, questionId);
  if (!result.ok || result.value.moduleId !== moduleId) notFound();
  const q = result.value;
  const title = `${q.paperLabel ?? "Past paper"} · Question ${q.number}`;

  return (
    <div className="module-page">
      <BackButton href={`/semester/${moduleId}`} label="Back to the course" />
      <h1>{title}</h1>
      <p>
        <KeyStatusBadge status={q.keyStatus} />
        {q.marks !== null && <span className="muted"> · {q.marks} marks</span>}
      </p>
      {q.notices.map((n) => (
        <p key={n} className="ai-notice">
          {n}
        </p>
      ))}
      {q.stem !== null && <blockquote style={{ whiteSpace: "pre-wrap" }}>{q.stem}</blockquote>}
      <p style={{ whiteSpace: "pre-wrap" }}>{q.prompt}</p>
      {q.needsDiagram && (
        <p role="note">
          This question uses a diagram{q.diagramNote === null ? "" : `: ${q.diagramNote}`}.{" "}
          {q.fileUploadId !== null && <a href={`/semester/${moduleId}/${q.fileUploadId}/file`}>Open your file to see it.</a>}
        </p>
      )}
      <PracticeForm questionId={questionId} options={q.options} multiline={q.answerType === "free_text" || q.answerType === "code"} attempted={q.attempted} />
    </div>
  );
}
