import { headers } from "next/headers";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { getAuth, getDropNotes, getMaterials } from "@/lib/server";
import { AiNotice } from "../../../../../_components/ai-notice";
import { PrintButton } from "../../../../../_components/print-button";
import "../../../notes/sheets.css";
import { DropNotesBody } from "./_backend/drop-notes-body";

export const maxDuration = 120;

/** A class's generated notes. Only the class's owner can open them; anyone else, and a class under the wrong course, gets "not found". */
export default async function DropNotesPage({ params }: { params: Promise<{ moduleId: string; dropId: string }> }) {
  const { moduleId, dropId } = await params;
  const session = await getAuth().api.getSession({ headers: await headers() });
  if (session === null) redirect("/sign-in");
  const userId = session.user.id;
  const summary = await getMaterials().getDropSummary(userId, dropId);
  if (summary === null || summary.drop.moduleId !== moduleId) notFound();
  const notes = await getDropNotes().get(userId, dropId);
  if (!notes.ok) notFound();
  const back = `/semester/${moduleId}/drops/${dropId}`;

  return (
    <div className="module-sheets">
      <Link className="btn btn-quiet" href={back}>Back to the class</Link>
      <h1>{notes.value?.sheet.content.title ?? `${summary.drop.title} notes`}</h1>
      {notes.value === null ? (
        <p className="muted">There are no notes for this class yet. Go back to the class to make them.</p>
      ) : (
        <>
          <DropNotesBody content={notes.value.sheet.content} stale={notes.value.stale} />
          <div className="module-sheet-actions no-print">
            <a className="btn btn-secondary" href={`${back}/notes/notes.md`} download>Download Markdown</a>
            <PrintButton />
          </div>
        </>
      )}
      <AiNotice />
    </div>
  );
}
