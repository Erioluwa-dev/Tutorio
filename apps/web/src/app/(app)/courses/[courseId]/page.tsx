import Link from "next/link";
import { headers } from "next/headers";
import { notFound, redirect } from "next/navigation";
import type { MasteryState } from "@tutorio/core";
import { getAuth, getLearning } from "@/lib/server";
import { MasteryBadge, MasteryMeter } from "../../_components/mastery-badge";
import { StartSessionForm } from "../../_components/start-session-form";

const completedStates = new Set<MasteryState>(["PROFICIENT", "MASTERED"]);

export default async function CoursePage({ params }: { params: Promise<{ courseId: string }> }) {
  const { courseId } = await params;
  const session = await getAuth().api.getSession({ headers: await headers() });
  if (session === null) redirect("/sign-in");
  const course = await getLearning().getCourseProgress(session.user.id, courseId);
  if (course === null) notFound();
  const completed = course.mastery.filter((concept) => completedStates.has(concept.state)).length;
  // First concept not yet proficient, in curriculum order: the natural place to continue.
  const upNext = course.mastery.find((c) => !completedStates.has(c.state));

  return (
    <>
      <p className="crumb"><Link href="/dashboard">← Today</Link></p>
      <header className="course-hero">
        <p className="eyebrow">Course</p>
        <h1 className="display">{course.title}</h1>
        <div className="progress-line" role="img" aria-label={`${String(completed)} of ${String(course.mastery.length)} concepts proficient or mastered`}>
          {course.mastery.map((c) => (
            <i key={c.conceptId} data-state={c.state} />
          ))}
        </div>
        <p className="muted">
          <span className="num">{completed}</span> of <span className="num">{course.mastery.length}</span> concepts proficient or mastered
        </p>
      </header>

      <ol className="syllabus">
        {course.mastery.map((concept, i) => {
          const next = concept.conceptId === upNext?.conceptId;
          return (
            <li key={concept.conceptId} data-next={next ? "" : undefined}>
              <span className="syllabus-num num">{String(i + 1).padStart(2, "0")}</span>
              <div className="syllabus-main">
                {next && <p className="eyebrow accent">Up next</p>}
                <h2>{concept.name}</h2>
                <div className="row small">
                  <MasteryMeter state={concept.state} />
                  <MasteryBadge state={concept.state} />
                </div>
              </div>
              <div className="syllabus-actions">
                <StartSessionForm
                  courseId={course.courseId}
                  conceptId={concept.conceptId}
                  label={concept.state === "UNKNOWN" ? "Start" : "Practise"}
                  variant={next ? undefined : "quiet"}
                />
                <Link href={`/courses/${course.courseId}/concepts/${concept.conceptId}`} className="small">
                  Study notes
                </Link>
              </div>
            </li>
          );
        })}
      </ol>
    </>
  );
}
