"use client";

import type { KeyStatus } from "@tutorio/core";
import { useActionState } from "react";
import { KeyStatusBadge, UnverifiedKeyNotice } from "../../../../_backend/key-status-badge";
import { AiNotice } from "../../../../_components/ai-notice";
import { StudyButton } from "../../_backend/map-controls";
import { checkAssignmentWorkingAction, draftAssignmentFeedbackAction, getAssignmentHintAction, getSimilarAssignmentQuestionAction, showWorkedSolutionAction, submitAssignmentAction } from "../actions";

type State<T> = { ok: true; value: T } | { ok: false; message: string } | null;

export function AssignmentQuestion({ moduleId, assignmentId, questionId, prompt, options, helpMode, helpAlreadyViewed, hintsUsed, questionNumber = 1, initialSolution = null, keyStatus = null }: { moduleId: string; assignmentId: string; questionId: string; prompt: string; options: { id: string; text: string }[] | null; helpMode: boolean; helpAlreadyViewed: boolean; hintsUsed: number; questionNumber?: number; initialSolution?: State<{ steps: string[]; finalAnswer: string | null; verified: boolean }>; keyStatus?: KeyStatus | null }) {
  const [answer, submit, pending] = useActionState(async (_: State<{ attemptId: string; outcome: string; countsTowardProgress: boolean; notices: string[] }>, form: FormData) => submitAssignmentAction(moduleId, assignmentId, questionId, form), null);
  const [solution, showSolution, solutionPending] = useActionState(async (_: State<{ steps: string[]; finalAnswer: string | null; verified: boolean }>, _form: FormData) => showWorkedSolutionAction(moduleId, assignmentId, questionId), initialSolution);
  const [hint, requestHint, hintPending] = useActionState(async (state: unknown, form: FormData) => getAssignmentHintAction(assignmentId, questionId, state, form), null);
  const [feedback, requestFeedback, feedbackPending] = useActionState(async (state: unknown, form: FormData) => draftAssignmentFeedbackAction(assignmentId, questionId, state, form), null);
  const [working, checkWorking, workingPending] = useActionState(async (state: unknown, form: FormData) => checkAssignmentWorkingAction(assignmentId, questionId, state, form), null);
  const [similar, trySimilar, similarPending] = useActionState(async (state: unknown, form: FormData) => getSimilarAssignmentQuestionAction(assignmentId, questionId, state, form), null);

  return <article className="panel assignment-question">
    <p className="assignment-eyebrow">Question {questionNumber} <KeyStatusBadge status={keyStatus} /></p>
    <h2>{prompt}</h2>
    <UnverifiedKeyNotice status={keyStatus} />
    {options?.length ? <ul className="assignment-options">{options.map((option) => <li key={option.id}><strong>{option.id}.</strong> {option.text}</li>)}</ul> : null}

    {helpMode || helpAlreadyViewed ? <>
      <p className="assignment-help-note">{helpAlreadyViewed
        ? "You've already viewed Help for this question. Answers here are recorded as assisted and won't raise your mastery. Try a similar question alone to practice independently."
        : "Help shows a full worked solution. It is recorded as assisted, so it won't raise your mastery. After viewing it, answers here are also assisted."}</p>
      {!solution?.ok && helpMode && <form action={showSolution}>
        <button className="btn btn-primary btn-block" disabled={solutionPending}>{solutionPending ? "Preparing worked solution…" : "Show worked solution"}</button>
        {solutionPending && <p className="assignment-pending" aria-live="polite">Preparing the worked solution…</p>}
      </form>}
      {solution?.ok && <section className="assignment-solution" aria-live="polite">
        <h3>Worked solution <span>{solution.value.verified ? "· verified" : "· not verified"}</span></h3>
        <ol>{solution.value.steps.map((step, i) => <li key={i}>{step}</li>)}</ol>
        {solution.value.finalAnswer && <p><strong>Answer:</strong> {solution.value.finalAnswer}</p>}
        <AiNotice />
      </section>}
      {solution?.ok === false && <p role="alert">{solution.message}</p>}
    </> : <>
      <p className="assignment-guided-note">I'll help you get there yourself. Only verified answers can count toward mastery.</p>
      {hintsUsed < 4
        ? <form action={requestHint}>
          <button className="btn btn-secondary" disabled={hintPending}>{hintPending ? "Getting hint…" : "Get a hint"}</button>
          {hintPending && <p className="assignment-pending" aria-live="polite">Getting a hint…</p>}
        </form>
        : <p className="assignment-locked" role="status">You've used all four hints for this question.</p>}
      {hint?.ok && <div className="assignment-response" aria-live="polite">
        <p className="assignment-eyebrow">Hint {hint.value.level} of 4</p>
        <p>{hint.value.hint}</p>
        <AiNotice />
      </div>}
      {hint?.ok === false && <p className="assignment-error" role="alert">{hint.message}</p>}
      <form className="assignment-form" action={checkWorking}>
        <label>Your steps<textarea name="lines" required maxLength={4000} /></label>
        <label>Final answer<input name="finalAnswer" maxLength={2000} /></label>
        <button className="btn btn-secondary" disabled={workingPending}>{workingPending ? "Checking your work…" : "Run working check"}</button>
        {workingPending && <p className="assignment-pending" aria-live="polite">Checking each step…</p>}
      </form>
      {working?.ok && <section className="assignment-response" aria-live="polite">
        {working.value.kind === "code"
          ? <pre>{working.value.execution.ok ? working.value.execution.stdout || "No output." : working.value.execution.error}</pre>
          : <ul>{working.value.steps.map((step) => <li key={step.line}>Step {step.line} · {step.verdict.replaceAll("_", " ")}</li>)}</ul>}
      </section>}
      {working?.ok === false && <p className="assignment-error" role="alert">{working.message}</p>}
      <form className="assignment-form" action={requestFeedback}>
        <label>Draft answer<textarea name="response" required maxLength={4000} /></label>
        <button className="btn btn-secondary" disabled={feedbackPending}>{feedbackPending ? "Reviewing draft…" : "Get draft feedback"}</button>
        {feedbackPending && <p className="assignment-pending" aria-live="polite">Reviewing your draft…</p>}
      </form>
      {feedback?.ok && <div className="assignment-response" aria-live="polite"><p>{feedback.value.feedback}</p><AiNotice /></div>}
      {feedback?.ok === false && <p className="assignment-error" role="alert">{feedback.message}</p>}
    </>}

    <form className="assignment-form" action={submit}>
      <label>Your answer<textarea name="response" required maxLength={4000} /></label>
      <button className="btn btn-primary" disabled={pending}>{pending ? "Submitting answer…" : "Submit answer"}</button>
      {pending && <p className="assignment-pending" aria-live="polite">Recording your answer…</p>}
    </form>
    {answer?.ok && <section className="assignment-response" aria-live="polite">
      <p>Answer recorded: {answer.value.outcome.replaceAll("_", " ")}.</p>
      <p>{answer.value.countsTowardProgress ? "This verified answer can count toward mastery." : "This answer won't raise your mastery."}</p>
      {answer.value.notices.map((notice) => <p key={notice}>{notice}</p>)}
    </section>}
    {answer?.ok === false && <p className="assignment-error" role="alert">{answer.message}</p>}

    {(helpAlreadyViewed || (helpMode && solution?.ok)) && <section className="assignment-similar">
      <form action={trySimilar}>
        <button className="btn btn-secondary" disabled={similarPending}>{similarPending ? "Finding a question…" : "Try a similar question alone"}</button>
        {similarPending && <p className="assignment-pending" aria-live="polite">Looking for a verified question on this topic…</p>}
      </form>
      {similar?.ok && <>
        <p aria-live="polite">No similar verified question is available yet.</p>
        <StudyButton moduleId={moduleId} conceptId={similar.value.conceptId} title="this topic" label="Study this topic" secondary />
      </>}
      {similar?.ok === false && <p className="assignment-error" role="alert">{similar.message}</p>}
    </section>}
  </article>;
}
