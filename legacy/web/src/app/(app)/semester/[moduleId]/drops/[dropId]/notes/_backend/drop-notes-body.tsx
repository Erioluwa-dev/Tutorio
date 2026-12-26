import { NOT_IN_CLASS_HEADING } from "@tutorio/learning";
import type { ModuleSheetContent } from "@tutorio/core";
import { NoteCitations } from "../../../../../../courses/[courseId]/concepts/[conceptId]/_backend/citations";
import "./drop-notes.css";

/**
 * The generated class notes. The tutor's own additions sit under a reserved heading; they are set apart and explained so a
 * student never mistakes them for something their teacher said.
 */
export function DropNotesBody({ content, stale }: { content: ModuleSheetContent; stale: boolean }) {
  return (
    <>
      {stale && <p className="notice" role="status">Your class changed since these notes were made. Go back to the class to make them again.</p>}
      {content.fallback && <p className="notice" role="status">The full notes are unavailable right now. You can try making them again.</p>}
      {content.sections.map((section, i) => {
        const extra = section.heading === NOT_IN_CLASS_HEADING;
        return (
          <section className={extra ? "panel drop-notes-extra" : "panel"} key={i}>
            <h2>{section.heading}</h2>
            {extra && <p className="drop-notes-extra-why">Added by your tutor. This part was not in your class material.</p>}
            <ul>
              {section.points.map((point, j) => (
                <li key={j}>
                  {point.text}{point.cite.map((n) => " [" + String(n) + "]").join("")}
                </li>
              ))}
            </ul>
          </section>
        );
      })}
      {content.selfCheck.length > 0 && (
        <section>
          <h2>Self-check</h2>
          <ul>{content.selfCheck.map((text, i) => <li key={i}>{text}</li>)}</ul>
        </section>
      )}
      <NoteCitations citations={content.citations} heading="h2" />
    </>
  );
}
