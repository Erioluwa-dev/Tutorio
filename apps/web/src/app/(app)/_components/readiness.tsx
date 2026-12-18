import Link from "next/link";
import { readinessLine, type ExamReadiness } from "@tutorio/core";
import { Icon } from "./row-icons";

export interface ModuleReadiness {
  moduleId: string;
  code: string;
  readiness: ExamReadiness;
}

type Ready = Extract<ExamReadiness, { status: "ready" }>;

/** "Exam in 3 days · Biggest boost: Limits (+12 points)". */
export function readinessMeta(readiness: Ready): string {
  const days = readiness.daysLeft;
  const exam = days === 0 ? "Exam today" : `Exam in ${String(days)} ${days === 1 ? "day" : "days"}`;
  const boost = readiness.boost;
  if (boost === null) return exam;
  return `${exam} · Biggest boost: ${boost.name} (+${String(boost.gain)} ${boost.gain === 1 ? "point" : "points"})`;
}

/**
 * The headline. At 0% a bare "You're 0% ready" reads as a verdict days before an exam, so it names the start instead;
 * the meta line beside it still gives the biggest boost.
 */
export function readinessTitle(code: string, readiness: ExamReadiness): string | null {
  if (readiness.status === "ready" && readiness.percent === 0) return `Start building readiness for ${code}`;
  return readinessLine(code, readiness);
}

/** Today: one row per module with an upcoming confirmed exam. */
export function ReadinessRows({ items }: { items: readonly ModuleReadiness[] }) {
  const rows = items.flatMap((item) => {
    const line = readinessTitle(item.code, item.readiness);
    return line === null || item.readiness.status !== "ready" ? [] : [{ ...item, line, meta: readinessMeta(item.readiness) }];
  });
  if (rows.length === 0) return null;
  return (
    <section aria-labelledby="readiness-heading" className="today-section" data-testid="readiness-rows">
      <h2 id="readiness-heading">Exam readiness</h2>
      <p className="help">From the concepts you have shown you know, weighted by how often past papers test them.</p>
      <ul className="today-rows">
        {rows.map((row) => (
          <li key={row.moduleId}>
            <Link href={`/semester/${row.moduleId}`} className="row-link">
              <span className="row-link-icon">
                <Icon name="calendar" />
              </span>
              <span className="row-link-body">
                <span className="row-link-title">{row.line}</span>
                <span className="row-link-meta">{row.meta}</span>
              </span>
              <span className="row-link-action">Open</span>
            </Link>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** Module page: the readiness line for this module, or nothing without an upcoming confirmed exam. */
export function ReadinessSummary({ code, readiness }: { code: string; readiness: ExamReadiness }) {
  const line = readinessTitle(code, readiness);
  if (line === null || readiness.status !== "ready") return null;
  return (
    <section aria-label="Exam readiness" className="panel" data-testid="readiness-summary">
      <p>
        <strong>{line}</strong>
      </p>
      <p className="help">{readinessMeta(readiness)}</p>
    </section>
  );
}
