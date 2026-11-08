import Link from "next/link";
import { headers } from "next/headers";
import { notFound, redirect } from "next/navigation";
import type { ConceptStatus, CourseConcept, CourseDetail } from "@tutorio/learning";
import { getAuth, getLearning } from "@/lib/server";
import { MasteryBadge } from "../../_components/mastery-badge";
import { Breadcrumbs, ProgressMeter } from "../../_components/page-chrome";
import { StartReviewForm } from "../../_components/start-review-form";
import { StartSessionForm } from "../../_components/start-session-form";

export const dynamic = "force-dynamic";

const ACTION_LABEL: Record<string, string> = {
  teach: "Learn",
  practice: "Practice",
  prerequisite_check: "Revisit the foundation:",
  advance: "Move on to",
  review: "Review",
  complete: "Course complete",
};

const day = (iso: string): string => iso.slice(0, 10);

function statusText(c: CourseConcept): string {
  const labels: Record<ConceptStatus, string> = {
    done: "Done for now",
    due_review: "Review due",
    ready: "Ready to start",
    in_progress: "In progress",
    needs_prerequisite: `Builds on ${c.blockedBy.join(" and ")}`,
  };
  return labels[c.status];
}

function Target({ course }: { course: CourseDetail }) {
  if (course.targetDate === null || course.daysToTarget === null) return null;
  const when = day(course.targetDate);
  if (course.daysToTarget < 0) return <>Target date {when} has passed.</>;
  if (course.daysToTarget === 0) return <>Target date is today ({when}).</>;
  return <>Target date {when}: {course.daysToTarget} {course.daysToTarget === 1 ? "day" : "days"} left.</>;
}

function ConceptCard({ course, concept }: { course: CourseDetail; concept: CourseConcept }) {
  const queuePlace = course.queue.indexOf(concept.conceptId);
  return (
    <li className="card" id={`concept-${concept.conceptId}`}>
      <div className="card-row">
        <h3>
          <Link href={`/courses/${course.courseId}/concepts/${concept.conceptId}`}>{concept.name}</Link>
        </h3>
        <MasteryBadge state={concept.state} />
      </div>
      <p className="muted">
        {statusText(concept)}
        {queuePlace >= 0 && concept.status !== "done" ? ` · Up next: ${String(queuePlace + 1)}` : ""}
        {concept.prerequisites.length > 0 && concept.status !== "needs_prerequisite" ? ` · Builds on ${concept.prerequisites.join(", ")}` : ""}
      </p>
      <p>{concept.evidenceSentence}</p>
      {concept.nextReviewAt !== null && <p className="muted">Next review {day(concept.nextReviewAt)}.</p>}
      <div className="actions">
        {concept.sessionId !== null ? (
          <Link className="button small" href={`/learn/${concept.sessionId}`}>
            Resume
          </Link>
        ) : concept.status === "due_review" ? (
          <StartReviewForm courseId={course.courseId} label="Start a review" />
        ) : (
          <StartSessionForm
            courseId={course.courseId}
            conceptId={concept.conceptId}
            label={concept.status === "done" ? "Practise again" : concept.status === "needs_prerequisite" ? "Start anyway" : "Start"}
            secondary={concept.status === "done" || concept.status === "needs_prerequisite"}
            small
          />
        )}
        <Link className="button secondary small" href={`/courses/${course.courseId}/concepts/${concept.conceptId}`}>
          Evidence and notes
        </Link>
      </div>
    </li>
  );
}

export default async function CoursePage({ params }: { params: Promise<{ courseId: string }> }) {
  const { courseId } = await params;
  const session = await getAuth().api.getSession({ headers: await headers() });
  if (session === null) redirect("/sign-in");
  const course = await getLearning().getCourseDetail(session.user.id, courseId);
  if (course === null) notFound();
  const rec = course.recommended;
  const names = new Map(course.concepts.map((c) => [c.conceptId, c.name]));
  const queue = course.queue.filter((id) => course.concepts.find((c) => c.conceptId === id)?.status !== "done");

  return (
    <>
      <Breadcrumbs items={[{ label: "Dashboard", href: "/dashboard" }, { label: course.title }]} />
      <h1>{course.title}</h1>
      <section aria-labelledby="progress-heading">
        <h2 id="progress-heading" className="sr-only">
          Progress
        </h2>
        <ProgressMeter value={course.proficientCount} max={course.totalCount} label="Concepts proficient or mastered">
          <p>
            <strong>
              {course.proficientCount} of {course.totalCount}
            </strong>{" "}
            concepts are proficient or mastered.
            {course.level !== null && ` Level: ${course.level}.`} <Target course={course} />
          </p>
        </ProgressMeter>
      </section>

      {course.resumable !== null && (
        <section className="panel" aria-labelledby="resume-heading">
          <h2 id="resume-heading">Pick up where you left off</h2>
          <p>
            {course.resumable.mode === "review" ? "Review" : course.resumable.conceptName}{" "}
            <span className="muted">({course.resumable.status === "PAUSED" ? "paused" : "in progress"})</span>
          </p>
          <Link className="button" href={`/learn/${course.resumable.sessionId}`}>
            Resume
          </Link>
        </section>
      )}

      <section className="panel feature" aria-labelledby="next-heading">
        <p className="eyebrow">Recommended next</p>
        <h2 id="next-heading">
          {rec.action === "complete" && course.proficientCount < course.totalCount ? "Nothing new is ready yet" : (ACTION_LABEL[rec.action] ?? "Continue with")}
          {rec.action === "complete" ? "" : ` ${rec.conceptName}`}
        </h2>
        <p>{rec.action === "review" ? `${rec.conceptName} is due for a short check. A short question shows it has stuck.` : rec.reason}</p>
        <div className="actions">
          {rec.action === "review" ? (
            <StartReviewForm courseId={course.courseId} label="Start a review" />
          ) : (
            rec.action !== "complete" && <StartSessionForm courseId={course.courseId} conceptId={rec.conceptId} label={`Start on ${rec.conceptName}`} />
          )}
        </div>
      </section>

      {course.dueReviews.length > 0 && (
        <section aria-labelledby="due-heading" className="panel warn">
          <h2 id="due-heading">Reviews due</h2>
          <p>
            {course.dueReviews.map((d) => d.name).join(", ")} {course.dueReviews.length === 1 ? "is" : "are"} ready for a check.
          </p>
          <StartReviewForm courseId={course.courseId} label="Start a review" />
        </section>
      )}

      <section aria-labelledby="queue-heading">
        <h2 id="queue-heading">Study queue</h2>
        {queue.length === 0 ? (
          <p>Every concept is proficient or mastered. Reviews will appear here when they are due.</p>
        ) : (
          <ol>
            {queue.map((id) => (
              <li key={id}>
                <a href={`#concept-${id}`}>{names.get(id) ?? id}</a>
              </li>
            ))}
          </ol>
        )}
      </section>

      <section aria-labelledby="concepts-heading">
        <h2 id="concepts-heading">Concepts</h2>
        <ul className="cards">
          {course.concepts.map((c) => (
            <ConceptCard key={c.conceptId} course={course} concept={c} />
          ))}
        </ul>
      </section>

      <p>
        <Link href={`/courses/${course.courseId}/materials`}>Your notes and materials for this course</Link>
      </p>
    </>
  );
}
