"use server";

import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { withUser, type FormState, type Outcome } from "@/lib/learning-actions";
import { deleteMaterialFlow, rereadMaterialFlow, uploadModuleMaterialFlow } from "@/lib/materials-actions";
import { getAuth, getMaterials } from "@/lib/server";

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
