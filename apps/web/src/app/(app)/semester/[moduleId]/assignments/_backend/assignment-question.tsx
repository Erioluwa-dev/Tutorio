"use client";

import { useActionState } from "react";
import { checkAssignmentWorkingAction, draftAssignmentFeedbackAction, getAssignmentHintAction, getSimilarAssignmentQuestionAction, showWorkedSolutionAction, submitAssignmentAction } from "../actions";

type State<T> = { ok: true; value: T } | { ok: false; message: string } | null;

export function AssignmentQuestion({ moduleId, assignmentId, questionId, prompt, helpMode, helpAlreadyViewed, initialSolution = null }: { moduleId: string; assignmentId: string; questionId: string; prompt: string; helpMode: boolean; helpAlreadyViewed: boolean; initialSolution?: State<{ steps: string[]; finalAnswer: string | null; verified: boolean }> }) {
  const [answer, submit, pending] = useActionState(async (_: State<{ attemptId: string; outcome: string; countsTowardProgress: boolean; notices: string[] }>, form: FormData) => submitAssignmentAction(moduleId, assignmentId, questionId, form), null);
  const [solution, showSolution, solutionPending] = useActionState(async (_: State<{ steps: string[]; finalAnswer: string | null; verified: boolean }>, _form: FormData) => showWorkedSolutionAction(moduleId, assignmentId, questionId), initialSolution);
  const [hint, requestHint, hintPending] = useActionState(async (state: unknown, form: FormData) => getAssignmentHintAction(assignmentId, questionId, state, form), null);
  const [feedback, requestFeedback, feedbackPending] = useActionState(async (state: unknown, form: FormData) => draftAssignmentFeedbackAction(assignmentId, questionId, state, form), null);
  const [working, checkWorking, workingPending] = useActionState(async (state: unknown, form: FormData) => checkAssignmentWorkingAction(assignmentId, questionId, state, form), null);
  const [similar, trySimilar, similarPending] = useActionState(async (state: unknown, form: FormData) => getSimilarAssignmentQuestionAction(assignmentId, questionId, state, form), null);
  return <article className="panel"><h2>Question</h2><p>{prompt}</p>
    {helpMode ? <>
      {!helpAlreadyViewed && <form action={showSolution}><button className="btn btn-primary" disabled={solutionPending}>Show worked solution</button></form>}
      {solution?.ok && <section aria-live="polite"><h3>Worked solution{solution.value.verified ? " · verified" : " · not verified"}</h3><ol>{solution.value.steps.map((step, i) => <li key={i}>{step}</li>)}</ol>{solution.value.finalAnswer && <p>Answer: {solution.value.finalAnswer}</p>}</section>}
      {solution?.ok === false && <p role="alert">{solution.message}</p>}
    </> : <>
      <form action={requestHint}><button className="btn btn-secondary" disabled={hintPending}>Get a hint</button></form>
      {hint?.ok && <p aria-live="polite">Hint {hint.value.level}: {hint.value.hint}</p>}
      {hint?.ok === false && <p role="alert">{hint.message}</p>}
      <form action={checkWorking}><label>Your steps<textarea name="lines" required maxLength={4000} /></label><label>Final answer<input name="finalAnswer" maxLength={2000} /></label><button className="btn btn-secondary" disabled={workingPending}>Run working check</button></form>
      {working?.ok && <pre aria-live="polite">{JSON.stringify(working.value.steps, null, 2)}</pre>}
      {working?.ok === false && <p role="alert">{working.message}</p>}
      <form action={requestFeedback}><label>Draft answer<textarea name="response" required maxLength={4000} /></label><button className="btn btn-secondary" disabled={feedbackPending}>Get draft feedback</button></form>
      {feedback?.ok && <p aria-live="polite">{feedback.value.feedback}</p>}
      {feedback?.ok === false && <p role="alert">{feedback.message}</p>}
    </>}
    <form action={submit}><label>Your answer<textarea name="response" required maxLength={4000} /></label><button className="btn btn-primary" disabled={pending}>Submit answer</button></form>
    {answer?.ok && <section aria-live="polite"><p>Answer recorded: {answer.value.outcome.replaceAll("_", " ")}.</p><p>{answer.value.countsTowardProgress ? "This verified answer can count toward mastery." : "This answer won't raise your mastery."}</p>{answer.value.notices.map((notice) => <p key={notice}>{notice}</p>)}</section>}
    {answer?.ok === false && <p role="alert">{answer.message}</p>}
    {helpMode && helpAlreadyViewed && <><form action={trySimilar}><button className="btn btn-secondary" disabled={similarPending}>Try a similar question alone</button></form>{similar?.ok && (similar.value.question ? <section aria-live="polite"><h3>Try this verified question on your own</h3><p>{similar.value.question.prompt}</p></section> : <p aria-live="polite">No similar verified question is available yet. <a href={`/semester/${moduleId}`}>Open your module</a> and start a study session on this topic.</p>)}{similar?.ok === false && <p role="alert">{similar.message}</p>}</>}
  </article>;
}
