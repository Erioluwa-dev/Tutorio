import { listAssignmentItems, listAssignmentReviewQuestions, getAssignment } from "@tutorio/db";
import { getQuestionPractice } from "@/lib/server";
import { AiNotice } from "../../../_components/ai-notice";
import { AssignmentQuestion } from "./_backend/assignment-question";
import { AssignmentConfirmForm, AssignmentModeToggle } from "./assignment-controls";

type Assignment = NonNullable<Awaited<ReturnType<typeof getAssignment>>>;
type AssignmentDrafts = Awaited<ReturnType<typeof listAssignmentReviewQuestions>>;
type AssignmentItems = Awaited<ReturnType<typeof listAssignmentItems>>;
type AssignmentViews = Awaited<ReturnType<ReturnType<typeof getQuestionPractice>["view"]>>[];

export function AssignmentView({
  moduleId,
  assignment,
  drafts,
  items,
  views,
}: {
  moduleId: string;
  assignment: Assignment;
  drafts: AssignmentDrafts;
  items: AssignmentItems;
  views: AssignmentViews;
}) {
  const dueDate = assignment.dueAt === null
    ? null
    : new Intl.DateTimeFormat("en", { dateStyle: "medium", timeZone: "UTC" }).format(assignment.dueAt);

  return <div className="assignment-page">
    <header className="assignment-header">
      <a className="btn btn-quiet assignment-back" href={`/semester/${moduleId}`}>Back to module</a>
      <p className="assignment-meta">
        Assignment
        {dueDate !== null && <> · due <time dateTime={assignment.dueAt?.toISOString()}>{dueDate}</time></>}
      </p>
      <h1>{assignment.title}</h1>
    </header>

    {assignment.status === "review" && <section className="assignment-review" aria-labelledby="assignment-review-title">
      <div>
        <p className="assignment-eyebrow">Private draft</p>
        <h2 id="assignment-review-title">Check the questions from your file</h2>
        <p className="assignment-copy">Review these private questions before you start. They won't be used for practice until you confirm them.</p>
      </div>
      {drafts.length > 0
        ? <ol className="assignment-drafts">{drafts.map((draft, index) => <li className="assignment-draft" key={draft.questionId}>
          <span className="assignment-question-number">Question {index + 1}</span>
          <p>{draft.prompt}</p>
          {draft.options !== null && <ul>{draft.options.map((option) => <li key={option.id}><strong>{option.id}.</strong> {option.text}</li>)}</ul>}
        </li>)}</ol>
        : <p className="assignment-empty">There are no questions to review. Go back to the module and upload the assignment again.</p>}
      {drafts.length > 0 && <AssignmentConfirmForm moduleId={moduleId} assignmentId={assignment.id} />}
      <p className="assignment-private-note">Only you can see this assignment.</p>
    </section>}

    {assignment.status === "ready" && <>
      <section className="assignment-mode" aria-label="Assignment help mode">
        {assignment.modeLockedBy === null
          ? <AssignmentModeToggle moduleId={moduleId} assignmentId={assignment.id} mode={assignment.mode} />
          : <p className="assignment-locked" role="status">{assignment.mode === "guided" ? "Guided" : "Help"} mode is locked for this assignment.</p>}
        <p className="assignment-copy" aria-live="polite">
          {assignment.mode === "guided"
            ? "Guided gives you hints, working checks and draft feedback. Only verified answers can count toward mastery."
            : "Help shows a full worked solution. It's recorded as assisted, so it won't raise your mastery."}
        </p>
      </section>

      {items.length === 0 && <section className="assignment-empty" role="status">
        <h2>No questions are ready</h2>
        <p>This assignment has no questions available to practice right now.</p>
      </section>}
      {items.length > 0 && <ol className="assignment-questions">{items.map((item, index) => {
        const view = views[index];
        if (view === undefined || !view.ok) {
          const message = view?.error.message ?? "The question could not be loaded.";
          return <li key={`${item.id}:${String(item.keyVersion)}`}>
            <section className="assignment-load-error" role="alert">
              <h2>Question unavailable</h2>
              <p>{message}</p>
              <a className="btn btn-secondary" href={`/semester/${moduleId}/assignments/${assignment.id}`}>Try again</a>
            </section>
          </li>;
        }

        const solution = item.workedSolution;
        const currentSolution = solution !== null && solution.keyStatus === view.value.keyStatus && solution.keyVersion === item.keyVersion;
        return <li key={`${item.id}:${String(item.keyVersion)}`}>
          <AssignmentQuestion moduleId={moduleId} assignmentId={assignment.id} questionId={item.questionId} prompt={view.value.prompt} options={view.value.options} helpMode={assignment.mode === "help"} helpAlreadyViewed={item.helpViewedAt !== null} hintsUsed={item.hintsUsed} questionNumber={index + 1} initialSolution={assignment.mode === "help" && currentSolution ? { ok: true, value: solution } : null} keyStatus={view.value.keyStatus} />
        </li>;
      })}</ol>}
    </>}

    <footer className="assignment-footer"><AiNotice /></footer>
  </div>;
}
