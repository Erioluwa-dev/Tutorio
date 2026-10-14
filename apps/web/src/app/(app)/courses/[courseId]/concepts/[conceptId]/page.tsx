import Link from "next/link";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import type { StudyNoteView } from "@tutorio/learning";
import { regenerateNotesAction, requestNotesAction } from "@/app/actions";
import { getAuth, getLearning } from "@/lib/server";
import { MasteryBadge } from "../../../../_components/mastery-badge";
import { NoteVisual } from "../../../../_components/note-visual";
import { PrintButton } from "../../../../_components/print-button";
import { StepButton } from "../../../../_components/step-button";

export const dynamic = "force-dynamic";

interface Params {
  params: Promise<{ courseId: string; conceptId: string }>;
}

function Evidence({ view }: { view: StudyNoteView }) {
  const e = view.content.evidence;
  return (
    <p>
      {e.masteryState} <MasteryBadge state={e.masteryState} />: {String(e.attemptsCounted)} attempts counted (
      {String(e.correct)} correct, {String(e.independentCorrect)} independent, {String(e.transferCorrect)} transfer).
    </p>
  );
}

export default async function ConceptNotesPage({ params }: Params) {
  const { courseId, conceptId } = await params;
  const session = await getAuth().api.getSession({ headers: await headers() });
  if (!session) redirect("/sign-in");
  const result = await getLearning().getStudyNote(session.user.id, courseId, conceptId);
  if (!result.ok) redirect("/dashboard");
  const view = result.value;
  const title = view === null ? "Study notes" : view.conceptName;
  const base = `/courses/${courseId}/concepts/${conceptId}`;

  return (
    <>
      <p>
        <Link href="/dashboard">Dashboard</Link>
      </p>
      <h1>{title} — study notes</h1>
      {view === null && (
        <>
          <p>No notes yet. They are written from questions you have already seen, so nothing new leaks in.</p>
          <StepButton action={requestNotesAction.bind(null, courseId, conceptId)} label="Write my study notes" />
        </>
      )}
      {view !== null && (
        <>
          {view.outOfDate && (
            <p role="status" className="notice">
              These notes are out of date: you have learned more since they were written.
            </p>
          )}
          {view.content.fallback && (
            <p role="status" className="notice">
              We could not write full notes right now. Try rewriting them below.
            </p>
          )}
          <p>{view.content.tldr}</p>
          {view.content.keyIdeas.length > 0 && (
            <section aria-labelledby="ideas-heading">
              <h2 id="ideas-heading">Key ideas</h2>
              <ul>
                {view.content.keyIdeas.map((idea, i) => (
                  <li key={i}>{idea}</li>
                ))}
              </ul>
            </section>
          )}
          {view.content.workedExample !== null && (
            <section aria-labelledby="example-heading">
              <h2 id="example-heading">Worked example</h2>
              <p>{view.content.workedExample.prompt}</p>
              <ul>
                {view.content.workedExample.steps.map((step, i) => (
                  <li key={i}>{step}</li>
                ))}
              </ul>
              <p>Answer: {view.content.workedExample.answer}</p>
            </section>
          )}
          {view.content.pitfalls.length > 0 && (
            <section aria-labelledby="pitfalls-heading">
              <h2 id="pitfalls-heading">Watch out for</h2>
              <ul>
                {view.content.pitfalls.map((pitfall, i) => (
                  <li key={i}>{pitfall.text}</li>
                ))}
              </ul>
            </section>
          )}
          {view.content.tryNext !== null && (
            <section aria-labelledby="next-heading">
              <h2 id="next-heading">Try next</h2>
              <p>{view.content.tryNext}</p>
            </section>
          )}
          {view.visual !== null && (
            <section aria-labelledby="diagram-heading">
              <h2 id="diagram-heading">Diagram</h2>
              <NoteVisual spec={view.visual} />
            </section>
          )}
          <section aria-labelledby="evidence-heading">
            <h2 id="evidence-heading">How you earned this</h2>
            <Evidence view={view} />
          </section>
          <p>
            <Link href={`${base}/notes.md`}>Download (.md)</Link> <PrintButton />
          </p>
          <StepButton
            action={regenerateNotesAction.bind(null, courseId, conceptId)}
            label="Rewrite my notes"
            pendingLabel="Rewriting..."
            secondary
          />
        </>
      )}
    </>
  );
}
