import Link from "next/link";
import type { ModuleRow } from "@tutorio/db";
import type { SemesterSummary } from "@/lib/semester-actions";
import { Icon } from "../_components/row-icons";
import "../_components/custom-module.css";
import { EnrolAllForm, EnrolToggleForm } from "../_components/semester-forms";

const unitsShort = (units: number | null): string => (units === null ? "units to be confirmed" : `${String(units)} ${units === 1 ? "unit" : "units"}`);
const kindLabel = (kind: ModuleRow["kind"]): string | null => (kind === null ? null : kind === "compulsory" ? "Compulsory" : "Elective");

/** The forest card at the top of My semester: what the student is enrolled in, and the one bulk action. */
export function SemesterSummaryCard({ summary }: { summary: SemesterSummary }) {
  return (
    <section className="highlight-card semester-summary" aria-labelledby="summary-heading">
      <h2 id="summary-heading" className="sr-only">
        Your semester so far
      </h2>
      <div className="semester-summary-numbers">
        <p className="semester-total" aria-live="polite">
          <span className="num">{String(summary.enrolledUnits)}</span> {summary.enrolledUnits === 1 ? "unit" : "units"} enrolled
        </p>
        <p className="semester-count">
          {String(summary.enrolledCount)} of {String(summary.totalCount)} courses enrolled
        </p>
      </div>
      {summary.missingCompulsory > 0 ? <EnrolAllForm accent /> : <p className="semester-all-done">You are enrolled in every compulsory course.</p>}
    </section>
  );
}

/**
 * One course in the list: the course itself is a row link to its page (when the student may open it), with the
 * Enrol / Enrolled toggle beside it. A course page exists for an enrolled student, or for one who left but still has
 * files there; for anyone else the row is not a link, since the page would be not-found.
 */
export function SemesterCourseRow({ m, enrolled, files, custom = false }: { m: ModuleRow; enrolled: boolean; files: number; custom?: boolean }) {
  const kind = kindLabel(m.kind);
  // A course the student made is always theirs to open, enrolled or not (its page also holds the delete).
  const linked = custom || enrolled || files > 0;
  const filesText = `${String(files)} ${files === 1 ? "file" : "files"} saved`;
  const body = (
    <>
      <span className="row-link-body">
        <span className="sem-course-code">
          {m.code}{custom && <span className="custom-course-badge">Your course</span>} <span className="sem-course-facts">· {unitsShort(m.units)}{kind !== null ? ` · ${kind}` : ""}</span>
        </span>
        <span className="row-link-title">{m.title}</span>
        {!enrolled && files > 0 ? (
          <span className="row-link-meta">{filesText}. They stay saved; you can delete them from the course page.</span>
        ) : enrolled ? (
          <span className="row-link-meta">
            {files > 0 ? filesText : m.topics.length > 0 ? `${String(m.topics.length)} topics` : "Course outline not available yet"}
          </span>
        ) : null}
      </span>
      {linked && <Icon name="chevron" className="row-link-chevron" />}
    </>
  );
  return (
    <li className={`sem-course${enrolled ? " is-enrolled" : ""}`}>
      {linked ? (
        <Link href={`/semester/${m.id}`} className="row-link sem-course-link">
          {body}
        </Link>
      ) : (
        <div className="sem-course-link">{body}</div>
      )}
      <EnrolToggleForm moduleId={m.id} code={m.code} enrolled={enrolled} />
    </li>
  );
}
