"use server";

import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { after } from "next/server";
import { withUser, type Outcome } from "@/lib/learning-actions";
import { chooseModuleLanguageFlow, jobStatusFlow, requestMapFlow, startExternalPrerequisiteFlow, startModuleFlow, startOverlayFlow, type JobStatus, type RequestMapResult, type StartResult } from "@/lib/module-actions";
import { getAuth, getDb, getJobRunner, getLearning, getModules } from "@/lib/server";

async function authed<T>(run: (userId: string) => Promise<Outcome<T>>): Promise<Outcome<T>> {
  const result = await withUser(async () => getAuth().api.getSession({ headers: await headers() }), run);
  if (!result.authenticated) redirect("/sign-in");
  return result.outcome;
}

/** Runs due jobs right after the response, so work does not wait for the next cron tick. A failure here is the cron's to retry. */
function kickJobs(): void {
  try {
    after(async () => {
      await getJobRunner().tick({ limit: 5, budgetMs: 50_000 });
    });
  } catch {
    // Outside a request scope there is nothing to defer to; the cron picks the job up.
  }
}

export type ActionOutcome<T> = { ok: true; value: T } | { ok: false; message: string };
const plain = <T>(o: Outcome<T>): ActionOutcome<T> => (o.ok ? { ok: true, value: o.value } : { ok: false, message: o.message });

export async function requestMapAction(moduleId: string): Promise<ActionOutcome<RequestMapResult>> {
  const outcome = await authed((userId) => requestMapFlow(getModules(), userId, { moduleId }));
  if (outcome.ok && "jobId" in outcome.value) kickJobs();
  revalidatePath(`/semester/${moduleId}`);
  return plain(outcome);
}

export async function chooseModuleLanguageAction(moduleId: string, language: "python" | "c"): Promise<ActionOutcome<{ language: "python" | "c" }>> {
  const outcome = await authed((userId) => chooseModuleLanguageFlow(getModules(), userId, { moduleId, language }));
  revalidatePath(`/semester/${moduleId}`);
  return plain(outcome);
}

/** Starts a session on the concept (or the recommended one); a student whose concept is not ready yet gets the job to wait for. */
export async function startStudyAction(moduleId: string, conceptId: string | null, sourceSessionId?: string): Promise<ActionOutcome<StartResult>> {
  const outcome = await authed((userId) => sourceSessionId === undefined
    ? startModuleFlow(getModules(), userId, { moduleId, ...(conceptId === null ? {} : { conceptId }) })
    : startExternalPrerequisiteFlow(getLearning(), getModules(), userId, { moduleId, conceptId, sessionId: sourceSessionId }));
  if (outcome.ok && "preparingJobId" in outcome.value) kickJobs();
  revalidatePath(`/semester/${moduleId}`);
  return plain(outcome);
}

/** Starts a session on one of the student's own extra topics; like `startStudyAction`, a topic still being prepared returns the job to wait for. */
export async function startOverlayAction(moduleId: string, conceptId: string): Promise<ActionOutcome<StartResult>> {
  const outcome = await authed((userId) => startOverlayFlow(getModules(), userId, { conceptId }));
  if (outcome.ok && "preparingJobId" in outcome.value) kickJobs();
  revalidatePath(`/semester/${moduleId}`);
  return plain(outcome);
}

export async function jobStatusAction(jobId: string): Promise<ActionOutcome<JobStatus>> {
  return plain(await authed((userId) => jobStatusFlow(getDb(), userId, { jobId })));
}
