import type { ModuleSheetView } from "@tutorio/learning";
import { AiNotice } from "../../../../_components/ai-notice";
import { StepButton } from "../../../../_components/step-button";
import { NoteCitations } from "../../../../courses/[courseId]/concepts/[conceptId]/_backend/citations";
import { buildSheetAction } from "../actions";

export function SheetView({
  moduleId, topic, view, exportUrl,
}: {
  moduleId: string;
  topic: number | null;
  view: ModuleSheetView | null;
  exportUrl: string;
}) {
  const content = view?.content;
  return (
    <>
      {view?.outOfDate && <p className="notice" role="status">This sheet is out of date. Rebuild it to use your latest materials.</p>}
      {content?.fallback && <p className="notice" role="status">The full sheet is unavailable right now. You can try building it again.</p>}
      {content?.sections.map((section, i) => (
        <section className="panel" key={i}>
          <h2>{section.heading}</h2>
          <ul>
            {section.points.map((point, j) => (
              <li key={j}>
                {point.text}{point.cite.map((n) => " [" + String(n) + "]").join("")}
              </li>
            ))}
          </ul>
        </section>
      ))}
      {content !== undefined && content.selfCheck.length > 0 && (
        <section>
          <h2>Self-check</h2>
          <ul>{content.selfCheck.map((text, i) => <li key={i}>{text}</li>)}</ul>
        </section>
      )}
      {content !== undefined && <NoteCitations citations={content.citations} heading="h2" />}
      <div className="module-sheet-actions">
        <StepButton
          action={buildSheetAction.bind(null, moduleId, topic, view !== null)}
          className="btn btn-primary"
          label={view === null ? (topic === null ? "Build summary sheet" : "Build revision sheet") : "Rebuild sheet"}
          pendingLabel="Building sheet..."
        />
        {content !== undefined && <a className="btn btn-secondary" href={exportUrl} download>Download Markdown</a>}
      </div>
      <AiNotice />
    </>
  );
}
