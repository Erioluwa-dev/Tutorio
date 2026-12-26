import Link from "next/link";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { listEnrolments, listModules, listOwnedCustomModules } from "@tutorio/db";
import { CURRENT_SEMESTER, semesterFilter, summariseSemester } from "@/lib/semester-actions";
import { getAuth, getDb, getMaterials } from "@/lib/server";
import { AddCustomCourseForm } from "../_components/custom-module-forms";
import { SemesterSetup } from "./semester-setup";
import { SemesterCourseRow, SemesterSummaryCard } from "./semester-view";
import "./semester.css";
import { ExamDates } from "./_backend/exam-dates";

export const dynamic = "force-dynamic";

/** "My semester": the courses of the student's semester, with enrolment and the units they add up to. */
export default async function SemesterPage({ searchParams }: { searchParams: Promise<{ examError?: string }> }) {
  // Re-checked here: layouts don't re-render on every navigation, so the page must not rely on them.
  const session = await getAuth().api.getSession({ headers: await headers() });
  if (!session) redirect("/sign-in");
  const db = getDb();
  const params = await searchParams;
  const [modules, enrolments, fileCounts, ownCourses] = await Promise.all([
    listModules(db, semesterFilter),
    listEnrolments(db, session.user.id),
    getMaterials().moduleFileCounts(session.user.id),
    listOwnedCustomModules(db, session.user.id),
  ]);
  const enrolledIds = new Set(enrolments.map((e) => e.module.id));
  const summary = summariseSemester(modules, enrolledIds);
  const totalUnits = modules.reduce((n, m) => n + (m.units ?? 0), 0);

  return (
    <div className="semester-page">
      <SemesterSetup
        showPicker={enrolments.length === 0}
        place={{ institution: CURRENT_SEMESTER.institution, institutionName: CURRENT_SEMESTER.institutionName, programme: CURRENT_SEMESTER.programme, level: CURRENT_SEMESTER.level }}
        courseCount={modules.length}
        units={totalUnits}
      >
        <p className="eyebrow">
          {CURRENT_SEMESTER.institution} · {CURRENT_SEMESTER.programme} · {String(CURRENT_SEMESTER.level)} level · First semester
        </p>
        <h1 id="semester-heading" tabIndex={-1}>
          My semester
        </h1>
        {enrolments.length > 0 && <Link href="/semester/exams" className="btn btn-secondary semester-exams-link">View exams and study plan</Link>}

        {modules.length === 0 ? (
          <section className="panel" aria-labelledby="empty-heading">
            <h2 id="empty-heading">No courses are listed yet</h2>
            <p>The courses for this semester have not been added. Please check back soon.</p>
          </section>
        ) : (
          <>
            <SemesterSummaryCard summary={summary} />
            <ExamDates userId={session.user.id} modules={enrolments.map((e) => ({ id: e.module.id, code: e.module.code }))} error={params.examError === "1"} />
            <ul className="sem-courses" aria-label="First semester courses">
              {modules.map((m) => (
                <SemesterCourseRow key={m.id} m={m} enrolled={enrolledIds.has(m.id)} files={fileCounts.get(m.id) ?? 0} />
              ))}
            </ul>
            {summary.enrolledCount > 0 && (
              <Link href="/dashboard" className="btn btn-primary btn-block semester-done">
                See today&apos;s plan
              </Link>
            )}
          </>
        )}

        {ownCourses.length > 0 && (
          <section aria-labelledby="own-courses-heading">
            <h2 id="own-courses-heading">Your own courses</h2>
            <ul className="sem-courses" aria-label="Your own courses">
              {ownCourses.map((m) => (
                <SemesterCourseRow key={m.id} m={m} custom enrolled={enrolledIds.has(m.id)} files={fileCounts.get(m.id) ?? 0} />
              ))}
            </ul>
          </section>
        )}
        <AddCustomCourseForm defaultInstitution={CURRENT_SEMESTER.institution} />
      </SemesterSetup>
    </div>
  );
}
