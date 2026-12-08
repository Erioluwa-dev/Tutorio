"use server";

import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { withUser, type FormState, type Outcome } from "@/lib/learning-actions";
import { decideTopicFlow } from "@/lib/drops-actions";
import { getAuth, getMaterials } from "@/lib/server";

async function authed<T>(run: (userId: string) => Promise<Outcome<T>>): Promise<Outcome<T>> {
  const result = await withUser(async () => getAuth().api.getSession({ headers: await headers() }), run);
  if (!result.authenticated) redirect("/sign-in");
  return result.outcome;
}

async function decide(moduleId: string, topicId: string, decision: "accept" | "dismiss"): Promise<FormState> {
  const outcome = await authed((userId) => decideTopicFlow(getMaterials(), userId, { topicId, decision }));
  // Revalidated by the topic's own drop, not the one in the URL, so a stale page cannot refresh someone else's.
  if (outcome.ok) revalidatePath(`/semester/${moduleId}/drops/${outcome.value.dropId}`);
  return { error: outcome.ok ? null : outcome.message };
}

export const acceptTopicAction = (moduleId: string, topicId: string): Promise<FormState> => decide(moduleId, topicId, "accept");
export const dismissTopicAction = (moduleId: string, topicId: string): Promise<FormState> => decide(moduleId, topicId, "dismiss");
