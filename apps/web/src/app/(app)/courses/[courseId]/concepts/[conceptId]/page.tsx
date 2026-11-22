import Link from "next/link";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import type { ConceptMasteryView, StudyNoteView } from "@tutorio/learning";
import { regenerateNotesAction, requestNotesAction } from "@/app/actions";
import { getAuth, getLearning } from "@/lib/server";
import { MasteryBadge } from "../../../../_components/mastery-badge";
import { AiNotice } from "../../../../_components/ai-notice";
import { Breadcrumbs } from "../../../../_components/page-chrome";
import { StartReviewForm } from "../../../../_components/start-review-form";
import { StartSessionForm } from "../../../../_components/start-session-form";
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


const OUTCOME_TEXT = { correct: "Correct", partially_correct: "Partly correct", incorrect: "Not yet correct", insufficient_evidence: "Could not be graded" } as const;
const day = (iso: string): string => iso.slice(0, 10);

/** Concept mastery (screen 7): the state, the evidence behind it, what is still missing, and what to do about it. */
function MasteryEvidence({ m, courseId }: { m: ConceptMasteryView; courseId: string }) {
  const active = m.misconceptions.filter((x) => x.status === "active");
  const resolved = m.misconceptions.filter((x) => x.status === "resolved");
  return (
    <>
      <p>{m.description}</p>
      <section aria-labelledby="state-heading" className="panel feature">
        <h2 id="state-heading">
          Where you stand: <MasteryBadge state={m.state} />
        </h2>
        <p>{m.evidenceSentence}</p>
        {m.lastChange !== null && (
          <p className="muted">
            Last change: {m.lastChange.fromState.toLowerCase()} to {m.lastChange.toState.toLowerCase()} on {day(m.lastChange.at)}.
          </p>
        )}
        <div className="actions">
          {m.reviewDue ? (
            <StartReviewForm courseId={courseId} label="Start a review" />
          ) : m.sessionId !== null ? (
            <Link className="button" href={`/learn/${m.sessionId}`}>
              Resume practice
            </Link>
          ) : (
            <StartSessionForm courseId={courseId} conceptId={m.conceptId} label="Practice this" />
          )}
        </div>
      </section>

      <section aria-labelledby="missing-heading">
        <h2 id="missing-heading">What is still missing</h2>
        {m.remaining.length === 0 ? (
          <p>Nothing for now. This concept is mastered.</p>
        ) : (
          <ul>
            {m.remaining.map((r) => (
              <li key={r}>{r}</li>
            ))}
          </ul>
        )}
        {m.nextReviewAt !== null && (
          <p>
            Next review: <strong>{day(m.nextReviewAt)}</strong>
            {m.reviewDue ? " (due now)" : ""}.
          </p>
        )}
      </section>

      {m.misconceptions.length > 0 && (
        <section aria-labelledby="mixups-heading">
          <h2 id="mixups-heading">Mix-ups we have seen</h2>
          <ul>
            {active.map((x) => (
              <li key={x.id}>
                {x.description} <span className="muted">(seen {x.seen} {x.seen === 1 ? "time" : "times"}, still open)</span>
              </li>
            ))}
            {resolved.map((x) => (
              <li key={x.id}>
                {x.description} <span className="muted">(cleared)</span>
              </li>
            ))}
          </ul>
        </section>
      )}

      {m.prerequisites.length > 0 && (
        <section aria-labelledby="builds-heading">
          <h2 id="builds-heading">Builds on</h2>
          <ul className="plain">
            {m.prerequisites.map((p) => (
              <li key={p.conceptId}>
                <Link href={`/courses/${courseId}/concepts/${p.conceptId}`}>{p.name}</Link> <MasteryBadge state={p.state} />
              </li>
            ))}
          </ul>
        </section>
      )}

      <section aria-labelledby="recent-heading">
        <h2 id="recent-heading">Recent answers</h2>
        {m.recent.length === 0 ? (
          <p>No answers on this concept yet.</p>
        ) : (
          <ul>
            {m.recent.map((a) => (
              <li key={a.attemptId}>
                {day(a.createdAt)}: {OUTCOME_TEXT[a.outcome]}
                {a.maxHintLevel > 0 ? `, hints up to level ${String(a.maxHintLevel)}` : ", no hints"}
                {a.isTransfer ? ", new situation" : ""}
              </li>
            ))}
          </ul>
        )}
      </section>
    </>
  );
}

export default async function ConceptNotesPage({ params }: Params) {
  const { courseId, conceptId } = await params;
  const session = await getAuth().api.getSession({ headers: await headers() });
  if (!session) redirect("/sign-in");
  const learning = getLearning();
  const [result, mastery] = await Promise.all([
    learning.getStudyNote(session.user.id, courseId, conceptId),
    learning.getConceptMastery(session.user.id, courseId, conceptId),
  ]);
  if (!result.ok || !mastery.ok) redirect("/dashboard");
  const view = result.value;
  const m = mastery.value;
  const base = `/courses/${courseId}/concepts/${conceptId}`;

  return (
    <>
      <Breadcrumbs items={[{ label: "Dashboard", href: "/dashboard" }, { label: m.courseTitle, href: `/courses/${courseId}` }, { label: m.name }]} />
      <h1>{m.name}</h1>
      <div className="no-print">
        <MasteryEvidence m={m} courseId={courseId} />
      </div>
      <h2 id="notes-heading">Study notes</h2>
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
          <AiNotice report={{ kind: "notes", courseId, conceptId }} />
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
