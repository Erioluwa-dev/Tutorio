import type { ReactNode } from "react";
import type { DropQueue, DropSummary } from "@tutorio/learning";
import type { FormState } from "@/lib/form-state";
import { BackButton } from "./row-icons";
import { DropQueueSection } from "./drop-queue";
import { DropTopic } from "./drop-topic";
import { classDate, dropStatusLabel } from "./drop-format";
import "./add-class.css";
import "./drop-page.css";

/** The body of a class's page: files, then what the analysis found, or why there is nothing yet. */
export function DropSummaryView({ summary, queue, backHref, accept, dismiss, study, start, notes }: { summary: DropSummary; queue: DropQueue | null; backHref: string; start: (item: { conceptId: string; name: string; overlay: boolean }) => ReactNode; study: (topic: { conceptId: string; name: string }) => ReactNode; accept: (topicId: string) => () => Promise<FormState>; dismiss: (topicId: string) => () => Promise<FormState>; notes?: ReactNode }) {
  const { drop } = summary;
  const label = dropStatusLabel(drop.status, drop.needsFiles);

  return (
    <div className="drop-page">
      <header className="module-head">
        <BackButton href={backHref} label="Back to the course" />
      </header>
      <h1>{drop.title}</h1>
      <p className="drop-meta">
        <span>{classDate(drop.takenOn)}</span>
        <span>{drop.fileCount === 1 ? "1 file" : `${String(drop.fileCount)} files`}</span>
        <span className={`drop-status is-${drop.needsFiles ? "needs" : drop.status}`}>{label}</span>
      </p>

      {summary.files.length > 0 && (
        <section aria-labelledby="files-heading">
          <h2 id="files-heading">Files</h2>
          <ul className="drop-files">
            {summary.files.map((f) => (
              <li key={f.id}>
                <span>{f.fileName}</span>
                <span className="muted">{f.status === "ready" ? "Read" : f.status === "failed" ? "Could not read" : "Reading"}</span>
              </li>
            ))}
          </ul>
        </section>
      )}

      {!drop.needsFiles && notes !== undefined && (
        <section aria-labelledby="notes-heading">
          <h2 id="notes-heading">Class notes</h2>
          {notes}
        </section>
      )}

      {drop.needsFiles ? (
        <p role="status" className="muted">
          This class needs files. Add pictures or notes from the course page and we will read them.
        </p>
      ) : !summary.analysed ? (
        <p role="status" className="muted">
          Not analysed yet. We are still working through this class; check back in a moment.
        </p>
      ) : (
        <>
          {queue !== null && <DropQueueSection queue={queue} start={start} />}

          <section aria-labelledby="covered-heading">
            <h2 id="covered-heading">What this class covered</h2>
            {summary.covered.length === 0 ? (
              <p className="muted">Nothing here matched the course topics yet.</p>
            ) : (
              <ul className="drop-concepts">
                {summary.covered.map((c) => (
                  <li key={c.conceptId}>
                    <span>{c.name}</span>
                    <span className="muted">{c.chunkCount === 1 ? "1 passage" : `${String(c.chunkCount)} passages`}</span>
                  </li>
                ))}
              </ul>
            )}
          </section>

          <section aria-labelledby="assumed-heading">
            <h2 id="assumed-heading">Worth revising first</h2>
            {summary.assumed.length === 0 ? (
              <p className="muted">This class did not lean on anything you have not already got.</p>
            ) : (
              <ul className="drop-concepts">
                {summary.assumed.map((c) => (
                  <li key={c.conceptId}>{c.name}</li>
                ))}
              </ul>
            )}
          </section>

          <section aria-labelledby="topics-heading">
            <h2 id="topics-heading">Extra topics from your class</h2>
            {summary.topics.length === 0 ? (
              <p className="muted">No extra topics were found.</p>
            ) : (
              <ul className="drop-topics">
                {summary.topics.map((t) => (
                  <DropTopic
                    key={t.id}
                    name={t.name}
                    description={t.description}
                    passageCount={t.passageCount}
                    status={t.status}
                    study={t.conceptId === null ? null : study({ conceptId: t.conceptId, name: t.name })}
                    accept={accept(t.id)}
                    dismiss={dismiss(t.id)}
                  />
                ))}
              </ul>
            )}
          </section>
        </>
      )}
    </div>
  );
}
