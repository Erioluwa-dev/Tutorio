"use server";

import { getAuth, getDb, getJobRunner, getMocks, getModules } from "@/lib/server";
import { getMock } from "@tutorio/db";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { startModuleFlow } from "@/lib/module-actions";
import { after } from "next/server";

export async function saveMockAnswerAction(moduleId: string, mockId: string, position: number, response: string) {
  const session = await getAuth().api.getSession({ headers: await headers() });
  if (!session) redirect("/sign-in");
  const stored = await getMock(getDb(), session.user.id, mockId);
  if (!stored || stored.exam.moduleId !== moduleId) redirect("/semester");
  const result = await getMocks().saveAnswer(session.user.id, mockId, position, response);
  revalidatePath(`/semester/${moduleId}/mock/${mockId}`);
  return result.ok ? { ok: true as const } : { ok: false as const, message: result.error.message };
}

export async function toggleMockFlagAction(moduleId: string, mockId: string, position: number, flagged: boolean) {
  const session = await getAuth().api.getSession({ headers: await headers() });
  if (!session) redirect("/sign-in");
  const stored = await getMock(getDb(), session.user.id, mockId);
  if (!stored || stored.exam.moduleId !== moduleId) redirect("/semester");
  const result = await getMocks().toggleFlag(session.user.id, mockId, position, flagged);
  revalidatePath(`/semester/${moduleId}/mock/${mockId}`);
  return result.ok ? { ok: true as const } : { ok: false as const, message: result.error.message };
}

export async function submitMockAction(moduleId: string, mockId: string) {
  const session = await getAuth().api.getSession({ headers: await headers() });
  if (!session) redirect("/sign-in");
  const stored = await getMock(getDb(), session.user.id, mockId);
  if (!stored || stored.exam.moduleId !== moduleId) redirect("/semester");
  const result = await getMocks().submit(session.user.id, mockId);
  revalidatePath(`/semester/${moduleId}/mock/${mockId}`);
  return result.ok ? { ok: true as const } : { ok: false as const, message: result.error.message };
}

export async function startStudyFromMockAction(moduleId: string, conceptId: string) {
  const user = await getAuth().api.getSession({ headers: await headers() });
  if (!user) redirect("/sign-in");
  const outcome = await startModuleFlow(getModules(), user.user.id, { moduleId, conceptId });
  if (!outcome.ok) return { ok: false as const, message: outcome.message };
  if ("preparingJobId" in outcome.value) {
    try { after(async () => { await getJobRunner().tick({ limit: 5, budgetMs: 50_000 }); }); } catch { /* cron fallback */ }
    return { ok: true as const, href: `/semester/${encodeURIComponent(moduleId)}` };
  }
  return { ok: true as const, href: `/learn/${encodeURIComponent(outcome.value.sessionId)}` };
}

export async function startMockAction(moduleId: string) {
  const session = await getAuth().api.getSession({ headers: await headers() });
  if (!session) redirect("/sign-in");
  const result = await getMocks().start(session.user.id, moduleId);
  if (!result.ok) redirect(`/semester/${encodeURIComponent(moduleId)}/mock?error=${encodeURIComponent(result.error.message)}`);
  if (!result.value.mockId) {
    const shortage = result.value.shortage;
    if (!shortage) redirect(`/semester/${encodeURIComponent(moduleId)}/mock?error=Could%20not%20start%20mock`);
    const query = new URLSearchParams({ shortage: String(shortage.total), ...Object.fromEntries(Object.entries(shortage.byStatus).map(([key, count]) => [key, String(count)])) });
    redirect(`/semester/${encodeURIComponent(moduleId)}/mock?${query.toString()}`);
  }
  redirect(`/semester/${encodeURIComponent(moduleId)}/mock/${encodeURIComponent(result.value.mockId)}`);
}
