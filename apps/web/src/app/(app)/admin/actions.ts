"use server";

import { headers } from "next/headers";
import { revalidatePath } from "next/cache";
import { decideReview } from "@tutorio/db";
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
