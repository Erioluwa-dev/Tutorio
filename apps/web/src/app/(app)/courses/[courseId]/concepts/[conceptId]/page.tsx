import Link from "next/link";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import type { ConceptMasteryView, StudyNoteView } from "@tutorio/learning";
import { regenerateNotesAction, requestNotesAction } from "@/app/actions";
import { getAuth, getLearning } from "@/lib/server";
import { MasteryBadge } from "../../../../_components/mastery-badge";
import { AiNotice } from "../../../../_components/ai-notice";
import { StartReviewForm } from "../../../../_components/start-review-form";
import { StartSessionForm } from "../../../../_components/start-session-form";
import { NoteVisual } from "../../../../_components/note-visual";
import { PrintButton } from "../../../../_components/print-button";
import { ReadAloudButton } from "../../../../_components/read-aloud-button";
import { StepButton } from "../../../../_components/step-button";
import { NoteCitations } from "./_backend/citations";
import "./notes.css";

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

/** The one thing to do from here, pinned at the bottom: practise (or resume, or the due review). The tutor needs a session, so it is not offered here. */
function PracticeAction({ m, courseId }: { m: ConceptMasteryView; courseId: string }) {
  if (m.reviewDue) return <StartReviewForm courseId={courseId} label="Start a review" />;
  if (m.sessionId !== null) {
    return (
      <Link className="btn btn-primary" href={`/learn/${m.sessionId}`}>
        Resume practice
      </Link>
    );
  }
  return <StartSessionForm courseId={courseId} conceptId={m.conceptId} label="Practise this topic" />;
}

/** Concept mastery (screen 7): the state, the evidence behind it, what is still missing, and what to do about it. */
function MasteryEvidence({ m, courseId }: { m: ConceptMasteryView; courseId: string }) {
  const active = m.misconceptions.filter((x) => x.status === "active");
  const resolved = m.misconceptions.filter((x) => x.status === "resolved");
  return (
    <section aria-labelledby="progress-heading" className="notes-progress">
      <h2 id="progress-heading">Your progress</h2>
      <p>{m.description}</p>
      <section aria-labelledby="state-heading" className="notes-card">
        <h3 id="state-heading">
          Where you stand: <MasteryBadge state={m.state} />
        </h3>
        <p>{m.evidenceSentence}</p>
        {m.lastChange !== null && (
          <p className="muted">
            Last change: {m.lastChange.fromState.toLowerCase()} to {m.lastChange.toState.toLowerCase()} on {day(m.lastChange.at)}.
          </p>
        )}
      </section>

      <section aria-labelledby="missing-heading">
        <h3 id="missing-heading">What is still missing</h3>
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
          <h3 id="mixups-heading">Mix-ups we have seen</h3>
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
          <h3 id="builds-heading">Builds on</h3>
          <ul className="notes-prereqs">
            {m.prerequisites.map((p) => (
              <li key={p.conceptId}>
                <MasteryBadge state={p.state} />
                <Link className="btn btn-secondary btn-sm" href={`/courses/${courseId}/concepts/${p.conceptId}`}>
                  Revise {p.name}
                </Link>
              </li>
            ))}
          </ul>
        </section>
      )}

      <section aria-labelledby="recent-heading">
        <h3 id="recent-heading">Recent answers</h3>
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
    </section>
  );
}

/** The notes themselves: summary, key ideas, worked example, common mistakes, diagram, and where they came from. */
function Notes({ view, courseId, conceptId }: { view: StudyNoteView; courseId: string; conceptId: string }) {
  const c = view.content;
  return (
    <>
      {view.outOfDate && (
        <p role="status" className="notice">
          These notes are out of date. Rewrite them to use your latest materials and progress.
        </p>
      )}
      {c.fallback && (
        <p role="status" className="notice">
          We could not write full notes right now. Try rewriting them below.
        </p>
      )}
      {c.keyIdeas.length > 0 && (
        <section aria-labelledby="ideas-heading" className="notes-card">
          <h3 id="ideas-heading">Key ideas</h3>
          <ul>
            {c.keyIdeas.map((idea, i) => (
              <li key={i}>{idea}</li>
            ))}
          </ul>
        </section>
      )}
      {c.workedExample !== null && (
        <section aria-labelledby="example-heading" className="notes-card">
          <h3 id="example-heading">Worked example</h3>
          <p>{c.workedExample.prompt}</p>
          <ol className="notes-steps">
            {c.workedExample.steps.map((step, i) => (
              <li key={i}>{step}</li>
            ))}
          </ol>
          <p className="notes-answer">
            <strong>Answer:</strong> {c.workedExample.answer}
          </p>
        </section>
      )}
      {c.schemaVersion === 2 && <NoteCitations citations={c.citations} />}
      {c.pitfalls.length > 0 && (
        <section aria-labelledby="pitfalls-heading" className="notes-card notes-mistake">
          <h3 id="pitfalls-heading">{c.pitfalls.length === 1 ? "Common mistake" : "Common mistakes"}</h3>
          <ul>
            {c.pitfalls.map((pitfall, i) => (
              <li key={i}>{pitfall.text}</li>
            ))}
          </ul>
        </section>
      )}
      {view.visual !== null && (
        <section aria-labelledby="diagram-heading" className="notes-card">
          <h3 id="diagram-heading">Diagram</h3>
          <NoteVisual spec={view.visual} />
        </section>
      )}
      {c.tryNext !== null && (
        <section aria-labelledby="next-heading" className="notes-card">
          <h3 id="next-heading">Try next</h3>
          <p>{c.tryNext}</p>
        </section>
      )}
      <section aria-labelledby="evidence-heading">
        <h3 id="evidence-heading">How you earned this</h3>
        <Evidence view={view} />
      </section>
      <AiNotice report={{ kind: "notes", courseId, conceptId }} />
      <div className="no-print">
        <StepButton
          className="btn btn-quiet btn-sm"
          action={regenerateNotesAction.bind(null, courseId, conceptId)}
          label="Rewrite my notes"
          pendingLabel="Rewriting..."
        />
      </div>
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
  const c = view?.content;

  return (
    <div className="notes-page">
      <div className="notes-bar no-print">
        <Link className="icon-btn" href={`/courses/${courseId}`} aria-label={`Back to ${m.courseTitle}`}>
          <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <path d="m15 6-6 6 6 6" />
          </svg>
        </Link>
        <span className="notes-bar-title">{m.courseTitle} · Notes</span>
        {c !== undefined && (
          <>
            <ReadAloudButton
              icon
              label="Read the notes aloud"
              texts={[c.tldr, ...c.keyIdeas, c.workedExample?.prompt, ...(c.workedExample?.steps ?? []), c.workedExample?.answer, ...c.pitfalls.map((p) => p.text), c.tryNext]}
            />
            <a className="icon-btn" href={`${base}/notes.md`} aria-label="Download notes (.md)" download>
              <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <path d="M12 4v12" />
                <path d="m6 10 6 6 6-6" />
                <path d="M4 20h16" />
              </svg>
            </a>
            <PrintButton icon />
          </>
        )}
      </div>
      <header className="notes-head">
        <MasteryBadge state={m.state} />
        <h1>{m.name}</h1>
        {c !== undefined && <p className="notes-lede">{c.tldr}</p>}
      </header>

      <section aria-labelledby="notes-heading" className="notes-body">
        <h2 id="notes-heading">Study notes</h2>
        {view === null ? (
          <div className="notes-card notes-empty">
            <p>No notes yet. They are written from questions you have already seen, so nothing new leaks in.</p>
            <StepButton className="btn btn-secondary" action={requestNotesAction.bind(null, courseId, conceptId)} label="Write my study notes" />
          </div>
        ) : (
          <Notes view={view} courseId={courseId} conceptId={conceptId} />
        )}
      </section>

      <div className="no-print">
        <MasteryEvidence m={m} courseId={courseId} />
      </div>

      <div className="notes-actions no-print">
        <PracticeAction m={m} courseId={courseId} />
      </div>
    </div>
  );
}
