"use server";

import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { withUser } from "@/lib/learning-actions";
import { getAssignments, getAuth } from "@/lib/server";

const formText = (form: FormData, key: string): string => {
  const value = form.get(key);
  return typeof value === "string" ? value : "";
};

export async function createAssignmentAction(moduleId: string, form: FormData): Promise<void> {
  const result = await withUser(async () => getAuth().api.getSession({ headers: await headers() }), async (userId) => {
    const prompt = formText(form, "prompt");
    const title = formText(form, "title");
    const conceptId = formText(form, "conceptId");
    const created = await getAssignments().create(userId, { moduleId, title, questions: [{ prompt, conceptIds: [conceptId] }] });
    return created.ok ? { ok: true as const, value: created.value } : { ok: false as const, message: created.error.message };
  });
  if (!result.authenticated) redirect("/sign-in");
  if (!result.outcome.ok) return;
  revalidatePath(`/semester/${moduleId}`);
  redirect(`/semester/${moduleId}/assignments/${result.outcome.value.id}`);
}

export async function confirmAssignmentAction(moduleId: string, assignmentId: string): Promise<void> {
  const result = await withUser(async () => getAuth().api.getSession({ headers: await headers() }), async (userId) => {
    const r = await getAssignments().confirm(userId, assignmentId);
    return r.ok ? { ok: true as const, value: null } : { ok: false as const, message: r.error.message };
  });
  if (!result.authenticated) redirect("/sign-in");
  if (result.outcome.ok) {
    revalidatePath(`/semester/${moduleId}/assignments/${assignmentId}`);
    redirect(`/semester/${moduleId}/assignments/${assignmentId}`);
  }
}

export async function setAssignmentModeAction(moduleId: string, assignmentId: string, form: FormData): Promise<{ ok: boolean; message?: string }> {
  const mode = formText(form, "mode") === "help" ? "help" : "guided";
  const result = await withUser(async () => getAuth().api.getSession({ headers: await headers() }), async (userId) => {
    const r = await getAssignments().setMode(userId, assignmentId, mode);
    return r.ok ? { ok: true as const, value: r.value } : { ok: false as const, message: r.error.message };
  });
  if (!result.authenticated) redirect("/sign-in");
  if (result.outcome.ok) revalidatePath(`/semester/${moduleId}/assignments/${assignmentId}`);
  return result.outcome;
}

export async function saveAssignmentModeAction(moduleId: string, assignmentId: string, form: FormData): Promise<void> {
  await setAssignmentModeAction(moduleId, assignmentId, form);
}

export async function submitAssignmentAction(moduleId: string, assignmentId: string, questionId: string, form: FormData) {
  const response = formText(form, "response");
  const result = await withUser(async () => getAuth().api.getSession({ headers: await headers() }), async (userId) => {
    const r = await getAssignments().submit(userId, assignmentId, questionId, { response });
    return r.ok ? { ok: true as const, value: r.value } : { ok: false as const, message: r.error.message };
  });
  if (!result.authenticated) redirect("/sign-in");
  if (result.outcome.ok) revalidatePath(`/semester/${moduleId}/assignments/${assignmentId}`);
  return result.outcome;
}

export async function showWorkedSolutionAction(moduleId: string, assignmentId: string, questionId: string) {
  const result = await withUser(async () => getAuth().api.getSession({ headers: await headers() }), async (userId) => {
    const r = await getAssignments().workedSolution(userId, assignmentId, questionId);
    return r.ok ? { ok: true as const, value: r.value } : { ok: false as const, message: r.error.message };
  });
  if (!result.authenticated) redirect("/sign-in");
  if (result.outcome.ok) revalidatePath(`/semester/${moduleId}/assignments/${assignmentId}`);
  return result.outcome;
}

export async function getAssignmentHintAction(assignmentId: string, questionId: string, _previous: unknown, _form: FormData) {
  const result = await withUser(async () => getAuth().api.getSession({ headers: await headers() }), async (userId) => {
    const r = await getAssignments().hint(userId, assignmentId, questionId);
    return r.ok ? { ok: true as const, value: r.value } : { ok: false as const, message: r.error.message };
  });
  if (!result.authenticated) redirect("/sign-in");
  return result.outcome;
}

export async function draftAssignmentFeedbackAction(assignmentId: string, questionId: string, _previous: unknown, form: FormData) {
  const response = formText(form, "response");
  const result = await withUser(async () => getAuth().api.getSession({ headers: await headers() }), async (userId) => {
    const r = await getAssignments().draftFeedback(userId, assignmentId, questionId, response);
    return r.ok ? { ok: true as const, value: r.value } : { ok: false as const, message: r.error.message };
  });
  if (!result.authenticated) redirect("/sign-in");
  return result.outcome;
}

export async function checkAssignmentWorkingAction(assignmentId: string, questionId: string, _previous: unknown, form: FormData) {
  const lines = formText(form, "lines").split("\n").map((line) => line.trim()).filter(Boolean).slice(0, 20);
  const finalAnswer = formText(form, "finalAnswer").slice(0, 2000);
  const result = await withUser(async () => getAuth().api.getSession({ headers: await headers() }), async (userId) => {
    const r = await getAssignments().checkWorking(userId, assignmentId, questionId, { lines, finalAnswer });
    return r.ok ? { ok: true as const, value: r.value } : { ok: false as const, message: r.error.message };
  });
  if (!result.authenticated) redirect("/sign-in");
  return result.outcome;
}

export async function getSimilarAssignmentQuestionAction(assignmentId: string, questionId: string, _previous: unknown, _form: FormData) {
  const result = await withUser(async () => getAuth().api.getSession({ headers: await headers() }), async (userId) => {
    const r = await getAssignments().similarQuestion(userId, assignmentId, questionId);
    return r.ok ? { ok: true as const, value: r.value } : { ok: false as const, message: r.error.message };
  });
  if (!result.authenticated) redirect("/sign-in");
  return result.outcome;
}
