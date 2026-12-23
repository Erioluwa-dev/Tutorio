"use server";

import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { after } from "next/server";
import { withUser, type FormState, type Outcome } from "@/lib/learning-actions";
import { decideTopicFlow, requestDropNotesFlow } from "@/lib/drops-actions";
import { getAuth, getDropNotes, getJobRunner, getMaterials } from "@/lib/server";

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

// `async` is required: Next rejects a "use server" export that is not an async function (an arrow that only returns a promise fails the build).
export async function acceptTopicAction(moduleId: string, topicId: string): Promise<FormState> {
  return decide(moduleId, topicId, "accept");
}
export async function dismissTopicAction(moduleId: string, topicId: string): Promise<FormState> {
  return decide(moduleId, topicId, "dismiss");
}

/** Runs due jobs right after the response, so the notes do not wait for the next cron tick. A failure here is the cron's to retry. */
function kickJobs(): void {
  try {
    after(async () => {
      await getJobRunner().tick({ limit: 5, budgetMs: 50_000 });
    });
  } catch {
    // Outside a request scope there is nothing to defer to; the cron picks the job up.
  }
}

export type NotesRequestOutcome = { ok: true; jobId: string } | { ok: false; message: string };

export async function requestDropNotesAction(moduleId: string, dropId: string): Promise<NotesRequestOutcome> {
  const outcome = await authed((userId) => requestDropNotesFlow(getDropNotes(), userId, { dropId }));
  if (!outcome.ok) return { ok: false, message: outcome.message };
  kickJobs();
  revalidatePath(`/semester/${moduleId}/drops/${dropId}`);
  return { ok: true, jobId: outcome.value.jobId };
}
