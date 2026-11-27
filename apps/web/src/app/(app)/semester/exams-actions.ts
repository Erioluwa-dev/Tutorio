"use server";

import { confirmExamProposal, upsertExam } from "@tutorio/db";
import { headers } from "next/headers";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { getAuth, getDb } from "@/lib/server";
import { parseExamDate } from "@tutorio/learning";

async function userId(): Promise<string | null> {
  return (await getAuth().api.getSession({ headers: await headers() }))?.user.id ?? null;
}
const field = (form: FormData, name: string): string => {
  const value = form.get(name);
  return typeof value === "string" ? value : "";
};
const returnPath = (form: FormData): string => field(form, "returnTo") === "/semester/exams" ? "/semester/exams" : "/semester";

export async function confirmProposal(form: FormData): Promise<void> {
  const user = await userId();
  const proposalId = field(form, "proposalId");
  const date = field(form, "date");
  const time = field(form, "time");
  const back = returnPath(form);
  const examAt = parseExamDate(date, time, new Date());
  if (!user || !proposalId || !examAt) redirect(`${back}?examError=1#exam-dates-heading`);
  const saved = await confirmExamProposal(getDb(), user, proposalId, { examAt, format: field(form, "format").slice(0, 40) || null });
  if (!saved) redirect(`${back}?examError=1#exam-dates-heading`);
  revalidatePath("/semester");
  revalidatePath("/semester/exams");
  revalidatePath("/dashboard");
  redirect(`${back}#exam-dates-heading`);
}

export async function saveManualExam(form: FormData): Promise<void> {
  const user = await userId();
  const moduleId = field(form, "moduleId");
  const date = field(form, "date");
  const time = field(form, "time");
  const back = returnPath(form);
  const now = new Date();
  const examAt = parseExamDate(date, time, now);
  if (!user || !moduleId || !examAt) redirect(`${back}?examError=1#exam-dates-heading`);
  const saved = await upsertExam(getDb(), { userId: user, moduleId, examAt, source: "manual", format: field(form, "format").slice(0, 40) || null });
  if (!saved) redirect(`${back}?examError=1#exam-dates-heading`);
  revalidatePath("/semester");
  revalidatePath("/semester/exams");
  revalidatePath("/dashboard");
  redirect(`${back}#exam-dates-heading`);
}
