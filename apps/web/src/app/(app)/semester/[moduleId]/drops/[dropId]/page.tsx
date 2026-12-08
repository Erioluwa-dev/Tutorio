import { headers } from "next/headers";
import { notFound, redirect } from "next/navigation";
import { getAuth, getDropNotes, getMaterials } from "@/lib/server";
import { DropSummaryView } from "../../../../_components/drop-summary";
import { ClassNotesButton } from "../../_backend/class-notes-button";
import { StudyButton } from "../../_backend/map-controls";
import { acceptTopicAction, dismissTopicAction } from "./actions";

/** One class's page. Only its owner can open it; anyone else, and a drop under the wrong course, gets "not found". */
export default async function DropPage({ params }: { params: Promise<{ moduleId: string; dropId: string }> }) {
  const { moduleId, dropId } = await params;
  const session = await getAuth().api.getSession({ headers: await headers() });
  if (!session) redirect("/sign-in");
  const summary = await getMaterials().getDropSummary(session.user.id, dropId);
  if (summary === null || summary.drop.moduleId !== moduleId) notFound();
  const queue = summary.analysed ? await getMaterials().getDropQueue(session.user.id, dropId) : null;
  const notes = summary.analysed ? await getDropNotes().get(session.user.id, dropId) : null;
  return (
    <DropSummaryView
      summary={summary}
      queue={queue}
      start={({ conceptId, name, overlay }) => <StudyButton moduleId={moduleId} conceptId={conceptId} title={name} label={`Start: ${name}`} accent overlay={overlay} />}
      notes={<ClassNotesButton moduleId={moduleId} dropId={dropId} analysed={summary.analysed} hasNotes={notes?.ok === true && notes.value !== null} stale={notes?.ok === true && notes.value?.stale === true} />}
      backHref={`/semester/${moduleId}`}
      study={({ conceptId, name }) => <StudyButton moduleId={moduleId} conceptId={conceptId} title={name} label="Study this topic" overlay />}
      accept={(topicId) => acceptTopicAction.bind(null, moduleId, topicId)}
      dismiss={(topicId) => dismissTopicAction.bind(null, moduleId, topicId)}
    />
  );
}
