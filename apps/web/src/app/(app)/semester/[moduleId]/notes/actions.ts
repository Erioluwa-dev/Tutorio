"use server";

import { revalidatePath } from "next/cache";
import { headers } from "next/headers";
import type { FormState } from "@/lib/learning-actions";
import { getAuth, getModuleSheets } from "@/lib/server";

export async function buildSheetAction(moduleId: string, topic: number | null, force: boolean): Promise<FormState> {
  const session = await getAuth().api.getSession({ headers: await headers() });
  if (session === null) return { error: "Sign in to build your study sheet." };
  const result = await getModuleSheets().buildSheet(session.user.id, moduleId, topic, force);
  if (!result.ok) {
    if (result.error.code === "generation_failed") return { error: "The rebuild failed. Your saved sheet is still available." };
    return { error: result.error.code === "notes_limit"
      ? "You have reached today's notes limit. Try again tomorrow."
      : "This study sheet is no longer available." };
  }
  revalidatePath("/semester/" + encodeURIComponent(moduleId) + "/notes");
  return { error: null };
}
