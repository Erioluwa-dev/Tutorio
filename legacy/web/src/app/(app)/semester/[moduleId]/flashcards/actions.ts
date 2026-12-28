"use server";

import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { reviewFlashcardFlow } from "@/lib/flashcard-actions";
import type { FormState } from "@/lib/form-state";
import { withUser } from "@/lib/learning-actions";
import { getAuth, getDb } from "@/lib/server";

/** Rates one card. The user comes from the session; the card must be theirs (checked in `recordReview`). */
export async function reviewModuleFlashcardAction(moduleId: string, flashcardId: string, _prev: FormState, form: FormData): Promise<FormState> {
  const result = await withUser(async () => getAuth().api.getSession({ headers: await headers() }), (userId) =>
    reviewFlashcardFlow(getDb(), userId, { flashcardId, rating: form.get("rating") }, new Date()),
  );
  if (!result.authenticated) redirect("/sign-in");
  revalidatePath(`/semester/${moduleId}/flashcards`);
  return { error: result.outcome.ok ? null : result.outcome.message };
}
