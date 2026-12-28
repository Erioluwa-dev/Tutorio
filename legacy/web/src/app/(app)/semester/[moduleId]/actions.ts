"use server";

import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { withUser, type FormState, type Outcome } from "@/lib/learning-actions";
import { deleteMaterialFlow, rereadMaterialFlow, uploadModuleMaterialFlow } from "@/lib/materials-actions";
import { makeFlashcardsFlow } from "@/lib/flashcard-actions";
import { makeStudyPackFlow } from "@/lib/study-pack-actions";
import { getAuth, getDb, getMaterials } from "@/lib/server";
import { kickJobs } from "@/lib/material-handlers";
import { addDropFileFlow, addDropTextFlow, createDropFlow, deleteDropFlow } from "@/lib/drops-actions";

async function authed<T>(run: (userId: string) => Promise<Outcome<T>>): Promise<Outcome<T>> {
  const result = await withUser(async () => getAuth().api.getSession({ headers: await headers() }), run);
  if (!result.authenticated) redirect("/sign-in");
  return result.outcome;
}

export async function uploadModuleMaterialAction(moduleId: string, _prev: FormState, form: FormData): Promise<FormState> {
  const outcome = await authed((userId) => uploadModuleMaterialFlow(getMaterials(), userId, { moduleId, file: form.get("file"), kind: form.get("kind"), pasted: form.get("pasted") }));
  // A failed read still leaves a row (so the student can see and delete it), hence the refresh either way.
  revalidatePath(`/semester/${moduleId}`);
  return { error: outcome.ok ? null : outcome.message };
}

export async function rereadModuleMaterialAction(moduleId: string, uploadId: string): Promise<FormState> {
  const outcome = await authed((userId) => rereadMaterialFlow(getMaterials(), userId, uploadId));
  revalidatePath(`/semester/${moduleId}`);
  return { error: outcome.ok ? null : outcome.message };
}

export async function deleteModuleMaterialAction(moduleId: string, uploadId: string): Promise<FormState> {
  const outcome = await authed((userId) => deleteMaterialFlow(getMaterials(), userId, uploadId));
  revalidatePath(`/semester/${moduleId}`);
  return { error: outcome.ok ? null : outcome.message };
}

/** Queues flashcards for one of the student's uploads; the upload must be theirs and ready. */
export async function makeModuleFlashcardsAction(moduleId: string, uploadId: string): Promise<FormState> {
  const outcome = await authed((userId) => makeFlashcardsFlow(getDb(), userId, uploadId, new Date()));
  if (outcome.ok) kickJobs();
  revalidatePath(`/semester/${moduleId}/flashcards`);
  return outcome.ok ? { error: null, jobId: outcome.value.jobId } : { error: outcome.message };
}

/** Queues a study pack (notes, a practice quiz, flashcards) for one of the student's uploads; it must be theirs and ready. */
export async function makeModuleStudyPackAction(moduleId: string, uploadId: string): Promise<FormState> {
  const outcome = await authed((userId) => makeStudyPackFlow(getDb(), userId, uploadId, new Date()));
  if (outcome.ok) kickJobs();
  revalidatePath(`/semester/${moduleId}`);
  return outcome.ok ? { error: null, jobId: outcome.value.jobId } : { error: outcome.message };
}

/** The client adds a class's files one request at a time, so each action returns plain data for one step. */
export type DropStep = { ok: true; duplicate: boolean; dropId: string | null } | { ok: false; error: string };

export async function createDropAction(moduleId: string, title: string, takenOn: string): Promise<DropStep> {
  const outcome = await authed((userId) => createDropFlow(getMaterials(), userId, { moduleId, title, takenOn }));
  revalidatePath(`/semester/${moduleId}`);
  return outcome.ok ? { ok: true, duplicate: false, dropId: outcome.value.dropId } : { ok: false, error: outcome.message };
}

export async function addDropFileAction(moduleId: string, dropId: string, form: FormData): Promise<DropStep> {
  const outcome = await authed((userId) => addDropFileFlow(getMaterials(), userId, { dropId, file: form.get("file"), pasted: form.get("pasted") }));
  revalidatePath(`/semester/${moduleId}`);
  return outcome.ok ? { ok: true, duplicate: outcome.value.duplicate, dropId: null } : { ok: false, error: outcome.message };
}

export async function addDropTextAction(moduleId: string, dropId: string, text: string): Promise<DropStep> {
  const outcome = await authed((userId) => addDropTextFlow(getMaterials(), userId, { dropId, text }));
  revalidatePath(`/semester/${moduleId}`);
  return outcome.ok ? { ok: true, duplicate: outcome.value.duplicate, dropId: null } : { ok: false, error: outcome.message };
}

export async function deleteDropAction(moduleId: string, dropId: string): Promise<FormState> {
  const outcome = await authed((userId) => deleteDropFlow(getMaterials(), userId, dropId));
  revalidatePath(`/semester/${moduleId}`);
  return { error: outcome.ok ? null : outcome.message };
}
