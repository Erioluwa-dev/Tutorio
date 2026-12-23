import Link from "next/link";
import { headers } from "next/headers";
import { notFound, redirect } from "next/navigation";
import type { ConceptStatus, CourseConcept, CourseDetail } from "@tutorio/learning";
import { getAuth, getLearning } from "@/lib/server";
import { MasteryBadge } from "../../_components/mastery-badge";
import { ProgressMeter } from "../../_components/page-chrome";
import { BackButton, Icon } from "../../_components/row-icons";
import { StartReviewForm } from "../../_components/start-review-form";
import { StartSessionForm } from "../../_components/start-session-form";
import { StrengthMeter } from "../../_components/progression";
import "./course.css";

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

/** One stop on the course map: where it stands, how strong it is, and the one thing to do with it. */
function ConceptNode({ course, concept, isNext }: { course: CourseDetail; concept: CourseConcept; isNext: boolean }) {
  const classes = ["concept-node", concept.status === "needs_prerequisite" ? "blocked" : "", isNext ? "next" : ""].filter(Boolean).join(" ");
  return (
    <li className={classes} id={`concept-${concept.conceptId}`} data-state={concept.state}>
      <span className="dot" aria-hidden="true" />
      <Link href={`/courses/${course.courseId}/concepts/${concept.conceptId}`} className="row-link concept-link">
        <span className="row-link-body">
          <span className="concept-link-head">
            <h3 className="row-link-title">{concept.name}</h3>
            <MasteryBadge state={concept.state} />
          </span>
          <span className="row-link-meta">
            {isNext ? "Up next · " : ""}
            {statusText(concept)}
            {concept.nextReviewAt !== null ? ` · next review ${day(concept.nextReviewAt)}` : ""}
          </span>
          {concept.strength !== null ? <StrengthMeter value={concept.strength} label="Strength" /> : <span className="row-link-meta">{concept.evidenceSentence}</span>}
        </span>
        <Icon name="chevron" className="row-link-chevron" />
      </Link>
      <div className="actions">
        {concept.sessionId !== null ? (
          <Link className="btn btn-primary btn-sm" href={`/learn/${concept.sessionId}`}>
            Resume
          </Link>
        ) : concept.status === "due_review" ? (
          <StartReviewForm courseId={course.courseId} label="Start a review" className="btn btn-primary btn-sm" />
        ) : (
          <StartSessionForm
            courseId={course.courseId}
            conceptId={concept.conceptId}
            label={concept.status === "done" ? "Practise again" : concept.status === "needs_prerequisite" ? "Start anyway" : "Start"}
            className={`btn btn-sm ${isNext ? "btn-primary" : "btn-secondary"}`}
          />
        )}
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
  const queue = course.queue.filter((id) => course.concepts.find((c) => c.conceptId === id)?.status !== "done");
  const byId = new Map(course.concepts.map((c) => [c.conceptId, c]));
  const upNext = queue.map((id) => byId.get(id)).filter((c): c is CourseConcept => c !== undefined && c.status !== "needs_prerequisite");
  const groups = [
    { title: "Up next", items: upNext },
    { title: "Unlocks after its foundations", items: course.concepts.filter((c) => c.status === "needs_prerequisite") },
    { title: "Done for now", items: course.concepts.filter((c) => c.status === "done") },
  ];

  return (
    <div className="wide-page course-page">
      <div className="course-head">
        <BackButton href="/dashboard" label="Back to Today" />
        <p className="course-kicker">Topic course</p>
        <Link href={`/courses/${course.courseId}/materials`} className="btn btn-secondary btn-sm">
          <Icon name="file" />
          Materials
        </Link>
        <Link href={`/courses/${course.courseId}/flashcards`} className="btn btn-secondary btn-sm">
          Flashcards
        </Link>
      </div>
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
          <Link className="btn btn-primary" href={`/learn/${course.resumable.sessionId}`}>
            Resume
          </Link>
        </section>
      )}

      <section className="highlight-card course-next" aria-labelledby="next-heading">
        <p className="highlight-kicker">Recommended next</p>
        <h2 id="next-heading">
          {rec.action === "complete" && course.proficientCount < course.totalCount ? "Nothing new is ready yet" : (ACTION_LABEL[rec.action] ?? "Continue with")}
          {rec.action === "complete" ? "" : ` ${rec.conceptName}`}
        </h2>
        <p>{rec.action === "review" ? `${rec.conceptName} is due for a short check. A short question shows it has stuck.` : rec.reason}</p>
        <div className="actions">
          {rec.action === "review" ? (
            <StartReviewForm courseId={course.courseId} label="Start a review" className="btn btn-accent" />
          ) : (
            rec.action !== "complete" && <StartSessionForm courseId={course.courseId} conceptId={rec.conceptId} label={`Start on ${rec.conceptName}`} className="btn btn-accent" />
          )}
        </div>
      </section>

      {course.dueReviews.length > 0 && (
        <section aria-labelledby="due-heading" className="panel warn">
          <h2 id="due-heading">Reviews due</h2>
          <p>
            {course.dueReviews.map((d) => d.name).join(", ")} {course.dueReviews.length === 1 ? "is" : "are"} ready for a check.
          </p>
          <StartReviewForm courseId={course.courseId} label="Start a review" className="btn btn-secondary" />
        </section>
      )}

      <section aria-labelledby="path-heading">
        <h2 id="path-heading">Your path</h2>
        {queue.length === 0 && <p>Every concept is proficient or mastered. Reviews will appear here when they are due.</p>}
        {groups.map(
          (g) =>
            g.items.length > 0 && (
              <div key={g.title}>
                <h3>{g.title}</h3>
                <ol className="concept-map">
                  {g.items.map((c) => (
                    <ConceptNode key={c.conceptId} course={course} concept={c} isNext={c.conceptId === queue[0]} />
                  ))}
                </ol>
              </div>
            ),
        )}
      </section>

      <section aria-labelledby="materials-heading">
        <h2 id="materials-heading">Your materials</h2>
        <Link href={`/courses/${course.courseId}/materials`} className="row-link">
          <span className="row-link-icon">
            <Icon name="file" />
          </span>
          <span className="row-link-body">
            <span className="row-link-title">Your notes and materials for this course</span>
            <span className="row-link-meta">Upload class notes, a syllabus or past papers</span>
          </span>
          <Icon name="chevron" className="row-link-chevron" />
        </Link>
      </section>
    </div>
  );
}
