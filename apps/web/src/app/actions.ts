"use server";

import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { after } from "next/server";
import {
  askTutorFlow,
  finishCourseFlow,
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
import { createCustomModuleFlow, deleteCustomModuleFlow } from "@/lib/custom-module-actions";
import { enrolAllCompulsoryFlow, enrolFlow, unenrolFlow } from "@/lib/semester-actions";
import { setThinkingLevelFlow } from "@/lib/thinking-level-actions";
import { getAuth, getCourseJobs, getCustomModules, getDb, getJobRunner, getLearning } from "@/lib/server";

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

/** Runs due jobs right after the response, so a new course does not wait for the next cron tick. A failure here is the cron's to retry. */
function kickJobs(): void {
  try {
    after(async () => {
      await getJobRunner().tick({ limit: 5, budgetMs: 50_000 });
    });
  } catch (error) {
    // Next throws a plain Error (no code) when `after` runs outside a request scope; there is nothing to defer to then and
    // the cron picks the job up. Anything else is unexpected: log its name only (messages can carry request data).
    if (error instanceof Error && error.message.includes("outside a request scope")) return;
    console.error(JSON.stringify({ event: "jobs.kick_failed", error: error instanceof Error ? error.name : "unknown" }));
  }
}

/** A hand-written course opens its session at once; any other topic returns the build job's id, which the page follows. */
export async function startCourseAction(_prev: FormState, form: FormData): Promise<FormState> {
  const outcome = await authed((userId) => startCourseFlow(getLearning(), getCourseJobs(), userId, formToObject(form)));
  if (outcome.ok) {
    if ("sessionId" in outcome.value) redirect(`/learn/${outcome.value.sessionId}`);
    kickJobs();
    return { error: null, failure: null, jobId: outcome.value.jobId };
  }
  return { ...toState(outcome), failure: outcome.failure ?? null };
}

/** Called once the page's stream says the build ended: opens the session on the new course, or says why there is none. */
export async function finishCourseAction(jobId: string): Promise<FormState> {
  const outcome = await authed((userId) => finishCourseFlow(getLearning(), getCourseJobs(), userId, { jobId }));
  if (outcome.ok) redirect(`/learn/${outcome.value}`);
  return { ...toState(outcome), failure: outcome.failure ?? null, jobId, finished: true };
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

/** Creates the student's own course, then opens its page (redirect throws, so it stays outside any handler). */
export async function createCustomModuleAction(_prev: FormState, form: FormData): Promise<FormState> {
  const outcome = await authed((userId) => createCustomModuleFlow(getCustomModules(), userId, formToObject(form)));
  if (!outcome.ok) return { error: outcome.message };
  refreshSemester();
  redirect(`/semester/${encodeURIComponent(outcome.value.moduleId)}`);
}

export async function deleteCustomModuleAction(moduleId: string): Promise<FormState> {
  const outcome = await authed((userId) => deleteCustomModuleFlow(getCustomModules(), userId, moduleId));
  if (!outcome.ok) return { error: outcome.message };
  refreshSemester();
  redirect("/semester");
}
