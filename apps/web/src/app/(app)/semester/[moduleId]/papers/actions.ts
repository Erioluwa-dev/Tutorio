"use server";

import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { after } from "next/server";
import type { PracticeResult } from "@tutorio/learning";
import { withUser, type Outcome } from "@/lib/learning-actions";
import {
  confirmPaperFlow,
  deleteItemFlow,
  editItemFlow,
  explainFlow,
  mergeItemsFlow,
  retryPaperFlow,
  setPaperSharingFlow,
  splitItemFlow,
  submitPracticeFlow,
} from "@/lib/past-paper-actions";
import { getAuth, getJobRunner, getPastPapers, getQuestionPractice } from "@/lib/server";

async function authed<T>(run: (userId: string) => Promise<Outcome<T>>): Promise<Outcome<T>> {
  const result = await withUser(async () => getAuth().api.getSession({ headers: await headers() }), run);
  if (!result.authenticated) redirect("/sign-in");
  return result.outcome;
}

export type ActionOutcome<T> = { ok: true; value: T } | { ok: false; message: string };
const plain = <T,>(o: Outcome<T>): ActionOutcome<T> => (o.ok ? { ok: true, value: o.value } : { ok: false, message: o.message });
const refresh = (moduleId: string, paperId?: string): void => {
  revalidatePath(`/semester/${moduleId}`);
  if (paperId !== undefined) revalidatePath(`/semester/${moduleId}/papers/${paperId}`);
};

export async function editItemAction(moduleId: string, paperId: string, input: unknown): Promise<ActionOutcome<null>> {
  const r = plain(await authed((u) => editItemFlow(getPastPapers(), u, input)));
  refresh(moduleId, paperId);
  return r;
}

export async function splitItemAction(moduleId: string, paperId: string, input: unknown): Promise<ActionOutcome<null>> {
  const r = plain(await authed((u) => splitItemFlow(getPastPapers(), u, input)));
  refresh(moduleId, paperId);
  return r;
}

export async function mergeItemsAction(moduleId: string, paperId: string, input: unknown): Promise<ActionOutcome<null>> {
  const r = plain(await authed((u) => mergeItemsFlow(getPastPapers(), u, input)));
  refresh(moduleId, paperId);
  return r;
}

export async function deleteItemAction(moduleId: string, paperId: string, input: unknown): Promise<ActionOutcome<null>> {
  const r = plain(await authed((u) => deleteItemFlow(getPastPapers(), u, input)));
  refresh(moduleId, paperId);
  return r;
}

export async function confirmPaperAction(moduleId: string, paperId: string): Promise<ActionOutcome<{ confirmed: number; merged: number }>> {
  const r = plain(await authed((u) => confirmPaperFlow(getPastPapers(), u, { paperId })));
  refresh(moduleId, paperId);
  return r;
}

export async function setPaperSharingAction(moduleId: string, paperId: string, on: boolean): Promise<ActionOutcome<{ merged: number; split: number }>> {
  const result = plain(await authed((u) => setPaperSharingFlow(getPastPapers(), u, { paperId, on })));
  if (result.ok) refresh(moduleId, paperId);
  return result;
}

export async function retryPaperAction(moduleId: string, paperId: string): Promise<ActionOutcome<{ jobId: string }>> {
  const r = plain(await authed((u) => retryPaperFlow(getPastPapers(), u, { paperId })));
  if (r.ok) {
    try {
      after(async () => {
        await getJobRunner().tick({ limit: 5, budgetMs: 50_000 });
      });
    } catch {
      // The cron picks it up.
    }
  }
  refresh(moduleId, paperId);
  return r;
}

export async function submitPracticeAction(questionId: string, response: string): Promise<ActionOutcome<PracticeResult>> {
  return plain(await authed((u) => submitPracticeFlow(getQuestionPractice(), u, { questionId, response })));
}

export async function explainAction(questionId: string): Promise<ActionOutcome<{ explanation: string; caveat: string | null }>> {
  return plain(await authed((u) => explainFlow(getQuestionPractice(), u, { questionId })));
}
