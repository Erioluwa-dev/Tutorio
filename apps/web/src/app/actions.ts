"use server";

import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import {
  askTutorFlow,
  formToObject,
  regenerateNotesFlow,
  reportContentFlow,
  reportQuestionFlow,
  requestHintFlow,
  requestNotesFlow,
  sessionStepFlow,
  startCourseFlow,
  startReviewFlow,
  startSessionFlow,
  submitAnswerFlow,
  withUser,
  type ActionResult,
  type FormState,
  type Outcome,
  type SessionStep,
} from "@/lib/learning-actions";
import { enrolAllCompulsoryFlow, enrolFlow, unenrolFlow } from "@/lib/semester-actions";
import { setThinkingLevelFlow } from "@/lib/thinking-level-actions";
import { getAuth, getDb, getLearning } from "@/lib/server";

async function authed<T>(run: (userId: string) => Promise<Outcome<T>>): Promise<Outcome<T>> {
  const result = await withUser(async () => getAuth().api.getSession({ headers: await headers() }), run);
  if (!result.authenticated) redirect("/sign-in");
  return result.outcome;
}

function toState(outcome: Outcome<unknown>, sessionId?: string): FormState {
  // A stale view is the usual cause of a rejected step, so show the fresh one.
  if (sessionId !== undefined && (outcome.ok || outcome.refresh === true)) revalidatePath(`/learn/${sessionId}`);
  return { error: outcome.ok ? null : outcome.message };
}

export async function startCourseAction(_prev: FormState, form: FormData): Promise<FormState> {
  const outcome = await authed((userId) => startCourseFlow(getLearning(), userId, formToObject(form)));
  if (outcome.ok) redirect(`/learn/${outcome.value}`);
  return { ...toState(outcome), failure: outcome.failure ?? null };
}

export async function startReviewAction(_prev: FormState, form: FormData): Promise<FormState> {
  const outcome = await authed((userId) => startReviewFlow(getLearning(), userId, formToObject(form)));
  if (outcome.ok) redirect(`/learn/${outcome.value}`);
  // Nothing due any more (a stale dashboard): show the fresh one.
  revalidatePath("/review");
  revalidatePath("/dashboard");
  return toState(outcome);
}

export async function startSessionAction(_prev: FormState, form: FormData): Promise<FormState> {
  const outcome = await authed((userId) => startSessionFlow(getLearning(), userId, formToObject(form)));
  if (outcome.ok) redirect(`/learn/${outcome.value}`);
  return toState(outcome);
}

export async function submitAnswerAction(sessionId: string, _prev: FormState, form: FormData): Promise<FormState> {
  const outcome = await authed((userId) => submitAnswerFlow(getLearning(), userId, sessionId, formToObject(form)));
  return toState(outcome, sessionId);
}

export async function requestHintAction(
  sessionId: string,
  questionId: string,
  confirmFullSolution: boolean,
): Promise<ActionResult<{ level: number; text: string }>> {
  const outcome = await authed((userId) =>
    requestHintFlow(getLearning(), userId, sessionId, { questionId, confirmFullSolution }),
  );
  if (!outcome.ok && outcome.refresh === true) revalidatePath(`/learn/${sessionId}`);
  return outcome.ok ? { ok: true, value: outcome.value } : { ok: false, message: outcome.message };
}

export async function askTutorAction(
  sessionId: string,
  message: string,
  history: { from: "student" | "tutor"; text: string }[],
): Promise<ActionResult<{ reply: string }>> {
  const outcome = await authed((userId) => askTutorFlow(getLearning(), userId, sessionId, { message, history }));
  if (!outcome.ok && outcome.refresh === true) revalidatePath(`/learn/${sessionId}`);
  return outcome.ok ? { ok: true, value: outcome.value } : { ok: false, message: outcome.message };
}

export async function reportQuestionAction(
  sessionId: string,
  questionId: string,
  reason: string,
  note: string,
): Promise<ActionResult<null>> {
  const outcome = await authed((userId) => reportQuestionFlow(getLearning(), userId, sessionId, { questionId, reason, note }));
  return outcome.ok ? { ok: true, value: null } : { ok: false, message: outcome.message };
}

/** Reports a mistake in teaching text, feedback, a tutor reply or study notes. The fields are checked again in the flow. */
export async function reportContentAction(request: {
  kind: string;
  sessionId?: string;
  courseId?: string;
  conceptId: string;
  reason: string;
  note: string;
  excerpt: string;
}): Promise<ActionResult<null>> {
  const outcome = await authed((userId) => reportContentFlow(getLearning(), userId, request));
  return outcome.ok ? { ok: true, value: null } : { ok: false, message: outcome.message };
}

async function step(kind: SessionStep, sessionId: string): Promise<FormState> {
  const outcome = await authed((userId) => sessionStepFlow(getLearning(), userId, kind, sessionId));
  return toState(outcome, sessionId);
}

export async function continueAction(sessionId: string): Promise<FormState> {
  return step("continue", sessionId);
}

export async function pauseAction(sessionId: string): Promise<FormState> {
  return step("pause", sessionId);
}

export async function resumeAction(sessionId: string): Promise<FormState> {
  return step("resume", sessionId);
}

function notesPath(courseId: string, conceptId: string): string {
  return `/courses/${courseId}/concepts/${conceptId}`;
}

export async function requestNotesAction(courseId: string, conceptId: string): Promise<FormState> {
  const outcome = await authed((userId) => requestNotesFlow(getLearning(), userId, { courseId, conceptId }));
  if (outcome.ok) revalidatePath(notesPath(courseId, conceptId));
  return { error: outcome.ok ? null : outcome.message };
}

export async function regenerateNotesAction(courseId: string, conceptId: string): Promise<FormState> {
  const outcome = await authed((userId) => regenerateNotesFlow(getLearning(), userId, { courseId, conceptId }));
  if (outcome.ok) revalidatePath(notesPath(courseId, conceptId));
  return { error: outcome.ok ? null : outcome.message };
}

// --- My semester (E-002) ---

function refreshSemester(): void {
  revalidatePath("/semester", "layout");
}

export async function enrolModuleAction(_prev: FormState, form: FormData): Promise<FormState> {
  const outcome = await authed((userId) => enrolFlow(getDb(), userId, formToObject(form)));
  refreshSemester();
  return toState(outcome);
}

export async function unenrolModuleAction(_prev: FormState, form: FormData): Promise<FormState> {
  const outcome = await authed((userId) => unenrolFlow(getDb(), userId, formToObject(form)));
  refreshSemester();
  return toState(outcome);
}

export async function enrolAllCompulsoryAction(): Promise<FormState> {
  const outcome = await authed((userId) => enrolAllCompulsoryFlow(getDb(), userId));
  refreshSemester();
  return toState(outcome);
}


/** The thinking-level setting (A-004). The Me screen that calls it comes with A-011. */
export async function setThinkingLevelAction(_prev: FormState, form: FormData): Promise<FormState> {
  const outcome = await authed((userId) => setThinkingLevelFlow(getDb(), userId, formToObject(form)));
  return toState(outcome);
}
