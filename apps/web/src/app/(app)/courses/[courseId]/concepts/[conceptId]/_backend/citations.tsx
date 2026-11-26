import { citationLabel, type Citation } from "@tutorio/core";
import "./citations.css";

export function NoteCitations({
  citations, heading: Heading = "h3",
}: {
  citations: readonly Citation[];
  heading?: "h2" | "h3";
}) {
  if (citations.length === 0) return null;
  return (
    <section aria-label="Uploaded sources">
      <Heading>Uploaded sources</Heading>
      <ul className="note-citation-list">
        {citations.map((citation) => {
          const file = "/materials/" + encodeURIComponent(citation.uploadId) + "/file";
          const href = citation.pageFrom === null ? file : file + "#page=" + String(citation.pageFrom);
          return (
            <li key={citation.n}>
              <a className="row-link" href={href} target="_blank" rel="noreferrer">
                <span className="row-link-title">[{citation.n}] {citationLabel(citation)}</span>
              </a>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
