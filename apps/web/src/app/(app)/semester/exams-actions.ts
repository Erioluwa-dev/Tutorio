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

export async function confirmProposal(form: FormData): Promise<void> {
  const user = await userId();
  const proposalId = field(form, "proposalId");
  const date = field(form, "date");
  const time = field(form, "time");
  const examAt = parseExamDate(date, time, new Date());
  if (!user || !proposalId || !examAt) redirect("/semester?examError=1");
  const saved = await confirmExamProposal(getDb(), user, proposalId, { examAt, format: field(form, "format").slice(0, 40) || null });
  if (!saved) redirect("/semester?examError=1");
  revalidatePath("/semester");
  revalidatePath("/dashboard");
}

export async function saveManualExam(form: FormData): Promise<void> {
  const user = await userId();
  const moduleId = field(form, "moduleId");
  const date = field(form, "date");
  const time = field(form, "time");
  const now = new Date();
  const examAt = parseExamDate(date, time, now);
  if (!user || !moduleId || !examAt) redirect("/semester?examError=1");
  const saved = await upsertExam(getDb(), { userId: user, moduleId, examAt, source: "manual", format: field(form, "format").slice(0, 40) || null });
  if (!saved) redirect("/semester?examError=1");
  revalidatePath("/semester");
  revalidatePath("/dashboard");
}
