"use server";

import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { withUser, type FormState, type Outcome } from "@/lib/learning-actions";
import { deleteMaterialFlow, rereadMaterialFlow, uploadMaterialFlow } from "@/lib/materials-actions";
import { makeFlashcardsFlow } from "@/lib/flashcard-actions";
import { makeStudyPackFlow } from "@/lib/study-pack-actions";
import { getAuth, getDb, getMaterials } from "@/lib/server";
import { kickJobs } from "@/lib/material-handlers";

async function authed<T>(run: (userId: string) => Promise<Outcome<T>>): Promise<Outcome<T>> {
  const result = await withUser(async () => getAuth().api.getSession({ headers: await headers() }), run);
  if (!result.authenticated) redirect("/sign-in");
  return result.outcome;
}

export async function uploadMaterialAction(courseId: string, _prev: FormState, form: FormData): Promise<FormState> {
  const outcome = await authed((userId) => uploadMaterialFlow(getMaterials(), userId, { courseId, file: form.get("file"), kind: form.get("kind"), pasted: form.get("pasted") }));
  // A failed read still leaves a row (so the student can see and delete it), hence the refresh either way.
  revalidatePath(`/courses/${courseId}/materials`);
  return { error: outcome.ok ? null : outcome.message };
}

export async function rereadMaterialAction(courseId: string, uploadId: string): Promise<FormState> {
  const outcome = await authed((userId) => rereadMaterialFlow(getMaterials(), userId, uploadId));
  revalidatePath(`/courses/${courseId}/materials`);
  return { error: outcome.ok ? null : outcome.message };
}

export async function deleteMaterialAction(courseId: string, uploadId: string): Promise<FormState> {
  const outcome = await authed((userId) => deleteMaterialFlow(getMaterials(), userId, uploadId));
  revalidatePath(`/courses/${courseId}/materials`);
  return { error: outcome.ok ? null : outcome.message };
}

/** Queues flashcards for one of the student's uploads; the upload must be theirs and ready. */
export async function makeFlashcardsAction(courseId: string, uploadId: string): Promise<FormState> {
  const outcome = await authed((userId) => makeFlashcardsFlow(getDb(), userId, uploadId, new Date()));
  if (outcome.ok) kickJobs();
  revalidatePath(`/courses/${courseId}/flashcards`);
  return outcome.ok ? { error: null, jobId: outcome.value.jobId } : { error: outcome.message };
}

/** Queues a study pack (notes, a practice quiz, flashcards) for one of the student's uploads; it must be theirs and ready. */
export async function makeStudyPackAction(courseId: string, uploadId: string): Promise<FormState> {
  const outcome = await authed((userId) => makeStudyPackFlow(getDb(), userId, uploadId, new Date()));
  if (outcome.ok) kickJobs();
  revalidatePath(`/courses/${courseId}/materials`);
  return outcome.ok ? { error: null, jobId: outcome.value.jobId } : { error: outcome.message };
}
