"use server";

import { headers } from "next/headers";
import { revalidatePath } from "next/cache";
import { decideContentReport, decideQuestionFlag, decideQuestionReports, decideReview, retireQuestion } from "@tutorio/db";
import { refreshQuestionFlags } from "@tutorio/learning";
import { z } from "zod";
import { isAdmin } from "@/lib/admin";
import { getAuth, getDb } from "@/lib/server";

const decisionSchema = z.object({ reviewId: z.string().trim().min(1).max(200), status: z.enum(["accepted", "rejected"]) });

/** Records a verdict on one pending entailment review. Re-checks the admin allowlist on every call. */
export async function decideReviewAction(reviewId: string, status: "accepted" | "rejected"): Promise<{ ok: boolean; message?: string }> {
  const session = await getAuth().api.getSession({ headers: await headers() });
  if (!session || !isAdmin(session.user.email, process.env)) return { ok: false, message: "Not allowed." };
  const parsed = decisionSchema.safeParse({ reviewId, status });
  if (!parsed.success) return { ok: false, message: "Invalid request." };
  const decided = await decideReview(getDb(), parsed.data.reviewId, { status: parsed.data.status, reviewer: session.user.email });
  revalidatePath("/admin");
  return decided ? { ok: true } : { ok: false, message: "That review was already decided." };
}

const questionDecisionSchema = z.object({
  questionId: z.string().trim().min(1).max(200),
  reason: z.string().trim().min(1).max(100).optional(),
  status: z.enum(["reviewed", "dismissed"]),
});

async function adminEmail(): Promise<string | null> {
  const session = await getAuth().api.getSession({ headers: await headers() });
  return session && isAdmin(session.user.email, process.env) ? session.user.email : null;
}

/** Closes every open student report on a question: `reviewed` (acted on) or `dismissed` (nothing wrong). */
export async function decideReportsAction(questionId: string, status: "reviewed" | "dismissed"): Promise<{ ok: boolean; message?: string }> {
  const reviewer = await adminEmail();
  if (reviewer === null) return { ok: false, message: "Not allowed." };
  const parsed = questionDecisionSchema.safeParse({ questionId, status });
  if (!parsed.success) return { ok: false, message: "Invalid request." };
  const decided = await decideQuestionReports(getDb(), parsed.data.questionId, parsed.data.status, reviewer, new Date());
  revalidatePath("/admin");
  return decided > 0 ? { ok: true } : { ok: false, message: "Those reports were already decided." };
}

const contentDecisionSchema = z.object({ reportId: z.string().trim().min(1).max(200), status: z.enum(["reviewed", "dismissed"]) });

/** Closes one student report about teaching, feedback, a tutor reply or a study note. Re-checks the admin allowlist. */
export async function decideContentReportAction(reportId: string, status: "reviewed" | "dismissed"): Promise<{ ok: boolean; message?: string }> {
  const reviewer = await adminEmail();
  if (reviewer === null) return { ok: false, message: "Not allowed." };
  const parsed = contentDecisionSchema.safeParse({ reportId, status });
  if (!parsed.success) return { ok: false, message: "Invalid request." };
  const decided = await decideContentReport(getDb(), parsed.data.reportId, parsed.data.status, reviewer, new Date());
  revalidatePath("/admin");
  return decided ? { ok: true } : { ok: false, message: "That report was already decided." };
}

/** Closes one automatic flag on a question. */
export async function decideFlagAction(questionId: string, reason: string, status: "reviewed" | "dismissed"): Promise<{ ok: boolean; message?: string }> {
  const reviewer = await adminEmail();
  if (reviewer === null) return { ok: false, message: "Not allowed." };
  const parsed = questionDecisionSchema.safeParse({ questionId, reason, status });
  if (!parsed.success || parsed.data.reason === undefined) return { ok: false, message: "Invalid request." };
  const decided = await decideQuestionFlag(getDb(), parsed.data.questionId, parsed.data.reason, parsed.data.status, reviewer, new Date());
  revalidatePath("/admin");
  return decided ? { ok: true } : { ok: false, message: "That flag was already decided." };
}

/**
 * Takes a question out of service for good: it is never served again, and its open reports and flags are closed.
 * Past attempts and mastery are not changed.
 */
export async function retireQuestionAction(questionId: string): Promise<{ ok: boolean; message?: string }> {
  const reviewer = await adminEmail();
  if (reviewer === null) return { ok: false, message: "Not allowed." };
  const parsed = questionDecisionSchema.pick({ questionId: true }).safeParse({ questionId });
  if (!parsed.success) return { ok: false, message: "Invalid request." };
  const outcome = await retireQuestion(getDb(), parsed.data.questionId, reviewer, new Date());
  revalidatePath("/admin");
  if (outcome === "not_found") return { ok: false, message: "That question no longer exists." };
  return outcome === "already" ? { ok: false, message: "That question was already retired." } : { ok: true };
}

/** Recomputes the automatic flags from recorded attempts and queues anything new. Safe to run repeatedly. */
export async function refreshFlagsAction(): Promise<{ ok: boolean; message: string }> {
  if ((await adminEmail()) === null) return { ok: false, message: "Not allowed." };
  const result = await refreshQuestionFlags(getDb(), new Date());
  revalidatePath("/admin");
  return { ok: true, message: `${String(result.flagged.length)} questions meet a flag rule; ${String(result.open)} are open for review.` };
}
