"use server";

import { revalidatePath } from "next/cache";
import { notFound, redirect } from "next/navigation";
import { decideKey, type KeyReviewDecision } from "@tutorio/learning";
import { z } from "zod";
import { requireReviewer } from "@/lib/reviewer";
import { getDb } from "@/lib/server";

export type ReviewActionState = { ok: boolean; message: string } | null;

const input = z.object({
  questionId: z.string().min(1).max(250),
  requestId: z.uuid(),
  kind: z.enum(["verify", "dispute", "clear", "retire"]),
  expectedLastDecisionAt: z.iso.datetime().nullable(),
});
const textField = (value: FormDataEntryValue | null): string => typeof value === "string" ? value : "";

function readDecision(kind: KeyReviewDecision["kind"], form: FormData): KeyReviewDecision | null {
  if (kind === "clear" || kind === "retire") return { kind };
  const note = textField(form.get("note"));
  if (kind === "dispute") return { kind, note };
  const holdsMarkScheme = form.get("holdsMarkScheme") === "on";
  if (form.get("answerKind") === "answer") {
    return { kind, note, holdsMarkScheme, value: { kind: "answer", answer: textField(form.get("answer")) } };
  }
  if (form.get("answerKind") !== "marking") return null;

  const descriptions = form.getAll("description").map(textField);
  const marks = form.getAll("marks").map(textField);
  if (descriptions.length > 6 || descriptions.length !== marks.length) return null;
  const points = descriptions.flatMap((description, i) => {
    const mark = marks[i] ?? "";
    return description.trim() === "" && mark.trim() === "" ? [] : [{ id: `p${String(i + 1)}`, description, marks: Number(mark) }];
  });
  return {
    kind, note, holdsMarkScheme,
    value: { kind: "marking", scheme: { points, partial_min: Number(textField(form.get("partialMin"))) } },
  };
}

export async function reviewKeyAction(
  questionId: string,
  requestId: string,
  kind: KeyReviewDecision["kind"],
  expectedLastDecisionAt: string | null,
  _previous: ReviewActionState,
  form: FormData,
): Promise<ReviewActionState> {
  const reviewer = await requireReviewer();
  if (!input.safeParse({ questionId, requestId, kind, expectedLastDecisionAt }).success) notFound();
  const decision = readDecision(kind, form);
  if (decision === null) return { ok: false, message: "Enter a valid answer or marking points." };
  const result = await decideKey({ db: getDb(), now: () => new Date(), requestId, expectedLastDecisionAt }, reviewer, questionId, decision);
  if (!result.ok) {
    if (result.error.code === "not_found") notFound();
    return { ok: false, message: result.error.message };
  }
  revalidatePath("/admin");
  revalidatePath("/admin/keys");
  revalidatePath(`/admin/keys/${encodeURIComponent(questionId)}`);
  if (kind === "retire") redirect("/admin/keys");
  return { ok: true, message: kind === "clear" ? "Human decisions cleared." : "Decision recorded." };
}
