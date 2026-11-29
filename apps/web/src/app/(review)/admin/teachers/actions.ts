"use server";

import { revalidatePath } from "next/cache";
import { notFound } from "next/navigation";
import { grantTeacherRole, revokeTeacherRole } from "@tutorio/db";
import { z } from "zod";
import { requireAdminReviewer } from "@/lib/reviewer";
import { getDb } from "@/lib/server";

export type TeacherActionState = { ok: boolean; message: string } | null;

const grantFields = z.object({
  email: z.string().trim().pipe(z.email().max(254)),
  institution: z.string().trim().min(1).max(80),
  moduleCodes: z.string().trim().max(1500),
});

export async function grantTeacherAction(_previous: TeacherActionState, form: FormData): Promise<TeacherActionState> {
  const admin = await requireAdminReviewer();
  const input = grantFields.safeParse({ email: form.get("email"), institution: form.get("institution"), moduleCodes: form.get("moduleCodes") });
  if (!input.success) return { ok: false, message: "Enter an existing account email and an institution." };
  const { email, institution, moduleCodes } = input.data;
  const codes = moduleCodes === "" ? null : moduleCodes.split(/[,\n]/).map((code) => code.trim()).filter(Boolean);
  const outcome = await grantTeacherRole(getDb(), admin, email, institution, codes, new Date());
  if (outcome === "granted") {
    revalidatePath("/admin/teachers");
    return { ok: true, message: "Teacher access granted." };
  }
  const message = outcome === "account_not_found" ? "No existing account matches that email."
    : outcome === "already_granted" ? "This account already has an active teacher grant. Revoke that grant to change its scope."
    : "Choose an institution and module codes offered by that institution.";
  return { ok: false, message };
}

export async function revokeTeacherAction(grantId: string, _previous: TeacherActionState, _form: FormData): Promise<TeacherActionState> {
  const admin = await requireAdminReviewer();
  if (!z.uuid().safeParse(grantId).success) notFound();
  const revoked = await revokeTeacherRole(getDb(), admin, grantId, new Date());
  revalidatePath("/admin/teachers");
  return revoked ? { ok: true, message: "Teacher access revoked." } : { ok: false, message: "This grant is no longer active." };
}
