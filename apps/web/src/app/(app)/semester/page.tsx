import Link from "next/link";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { listEnrolments, listModules, type ModuleRow } from "@tutorio/db";
import { CURRENT_SEMESTER, semesterFilter, summariseSemester, unitsLabel } from "@/lib/semester-actions";
import { getAuth, getDb, getMaterials } from "@/lib/server";
import { Breadcrumbs } from "../_components/page-chrome";
import { EnrolAllForm, EnrolToggleForm } from "../_components/semester-forms";

export const dynamic = "force-dynamic";

function ModuleCard({ m, enrolled, files }: { m: ModuleRow; enrolled: boolean; files: number }) {
  return (
    <li className="card module-card">
      <div className="card-row">
        <div>
          <h3>
            <span className="module-code">{m.code}</span> {m.title}
          </h3>
          <p className="module-meta">
            <span>{unitsLabel(m.units)}</span>
            {m.kind !== null && <span className="tag">{m.kind === "compulsory" ? "Compulsory" : "Elective"}</span>}
            {enrolled && <span className="tag enrolled">Enrolled</span>}
          </p>
          {!enrolled && files > 0 && (
            <>
              <p className="module-link">
                <Link href={`/semester/${m.id}`}>
                  {String(files)} {files === 1 ? "file" : "files"} saved
                </Link>
              </p>
              <p className="muted">Your files for this course stay saved. You can delete them from the course page.</p>
            </>
          )}
          {enrolled && (
            <p className="module-link">
              <Link href={`/semester/${m.id}`} aria-label={`Notes, past papers and files for ${m.code}`}>
                Notes and files
              </Link>
            </p>
          )}
        </div>
        <EnrolToggleForm moduleId={m.id} code={m.code} enrolled={enrolled} />
      </div>
      {m.topics.length === 0 ? (
        <p className="muted module-topics-empty">Course outline not available yet</p>
      ) : (
        <details className="module-topics">
          <summary>
            Topics <span className="muted">({String(m.topics.length)})</span>
          </summary>
          <ul>
            {m.topics.map((t) => (
              <li key={t}>{t}</li>
            ))}
          </ul>
        </details>
      )}
    </li>
  );
}

/** "My semester": the courses of the student's semester, with enrolment and the units they add up to. */
export default async function SemesterPage() {
  // Re-checked here: layouts don't re-render on every navigation, so the page must not rely on them.
  const session = await getAuth().api.getSession({ headers: await headers() });
  if (!session) redirect("/sign-in");
  const db = getDb();
  const [modules, enrolments, fileCounts] = await Promise.all([
    listModules(db, semesterFilter),
    listEnrolments(db, session.user.id),
    getMaterials().moduleFileCounts(session.user.id),
  ]);
  const enrolledIds = new Set(enrolments.map((e) => e.module.id));
  const summary = summariseSemester(modules, enrolledIds);

  return (
    <>
      <Breadcrumbs items={[{ label: "Dashboard", href: "/dashboard" }, { label: "My semester" }]} />
      <p className="eyebrow">
        {CURRENT_SEMESTER.institutionName} · {CURRENT_SEMESTER.programme} · {String(CURRENT_SEMESTER.level)} level · First semester
      </p>
      <h1>My semester</h1>

      {modules.length === 0 ? (
        <section className="panel" aria-labelledby="empty-heading">
          <h2 id="empty-heading">No courses are listed yet</h2>
          <p>The courses for this semester have not been added. Please check back soon.</p>
        </section>
      ) : (
        <>
          <section className="panel semester-summary" aria-labelledby="summary-heading">
            <h2 id="summary-heading">Your semester so far</h2>
            <p className="semester-total" aria-live="polite">
              <span className="num">{String(summary.enrolledUnits)}</span> {summary.enrolledUnits === 1 ? "unit" : "units"} enrolled
            </p>
            <p className="muted">
              {String(summary.enrolledCount)} of {String(summary.totalCount)} courses
            </p>
            {summary.missingCompulsory > 0 ? (
              <EnrolAllForm />
            ) : (
              <p>You are enrolled in every compulsory course.</p>
            )}
          </section>

          <ul className="cards" aria-label="Courses this semester">
            {modules.map((m) => (
              <ModuleCard key={m.id} m={m} enrolled={enrolledIds.has(m.id)} files={fileCounts.get(m.id) ?? 0} />
            ))}
          </ul>
        </>
      )}
    </>
  );
}
