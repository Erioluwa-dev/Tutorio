import { and, eq, sql } from "drizzle-orm";
import { canClear, canRetire, type KeyStatus, type KeyValue, type Reviewer } from "@tutorio/core";
import {
  addKeyEvidenceTx,
  afterLastHumanDecision,
  clearHumanKeyEvidenceTx,
  getActiveTeacherRole,
  getKeyReviewTarget,
  keyReviewScope,
  lockPastQuestionModule,
  lockQuestionForReview,
  pastQuestion,
  questionFamily,
  questionKeyEvidence,
  questionReport,
  retireQuestionTx,
  REVIEW_REDACTION,
  type Db,
} from "@tutorio/db";
import type { Result } from "../types";
import { validateMarkingPoints } from "./pipeline";

export type KeyReviewDecision =
  | { kind: "verify"; value: KeyValue; holdsMarkScheme: boolean; note?: string }
  | { kind: "dispute"; note: string }
  | { kind: "clear" }
  | { kind: "retire" };

type ReviewResult = Result<{ status: KeyStatus | null }>;
type ReviewTarget = NonNullable<Awaited<ReturnType<typeof getKeyReviewTarget>>>;

const hidden = (): ReviewResult => ({ ok: false, error: { code: "not_found", message: "Question not found." } });
const invalid = (message: string): ReviewResult => ({ ok: false, error: { code: "invalid_input", message } });
const reviewed = (status: KeyStatus | null): ReviewResult => ({ ok: true, value: { status } });

function validateReviewValue(item: ReviewTarget, value: KeyValue): KeyValue | null {
  if (item.keyClass === "open") {
    if (value.kind !== "marking" || value.scheme.points.some((point) => point.description.includes(REVIEW_REDACTION))) return null;
    const scheme = validateMarkingPoints(value.scheme, item.marks, 6);
    return scheme === null ? null : { kind: "marking", scheme };
  }
  if (value.kind !== "answer") return null;
  const answer = value.answer.trim();
  if (answer.length === 0 || answer.length > 2000 || answer.includes(REVIEW_REDACTION)) return null;
  if (item.answerType === "multiple_choice" && !item.options?.some((option) => option.id === answer)) return null;
  return { kind: "answer", answer };
}

export async function decideKey(
  deps: { db: Db; now: () => Date; requestId?: string; expectedLastDecisionAt?: string | null },
  reviewer: Reviewer,
  questionId: string,
  decision: KeyReviewDecision,
): Promise<ReviewResult> {
  if (decision.kind === "clear" && !canClear(reviewer)) return hidden();
  if (decision.kind === "retire" && !canRetire(reviewer)) return hidden();

  return deps.db.transaction(async (tx) => {
    // Re-read a teacher's current grant under a lock that conflicts with revocation.
    const active = reviewer.kind === "admin" ? reviewer : await getActiveTeacherRole(tx, reviewer.userId, true);
    if (active === null) return hidden();

    const scope = keyReviewScope(active);
    if ((await getKeyReviewTarget(tx, questionId, scope)) === null) return hidden();
    await lockPastQuestionModule(tx, questionId);
    if (!(await lockQuestionForReview(tx, questionId))) return hidden();
    const item = await getKeyReviewTarget(tx, questionId, scope);
    if (item === null) return hidden();

    const now = await afterLastHumanDecision(tx, questionId, deps.now());
    const auditor = active.kind === "admin" ? active.email : active.userId;
    if (decision.kind === "retire") {
      const result = await retireQuestionTx(tx, questionId, auditor, now);
      return result === "retired" ? reviewed(null) : hidden();
    }
    if (decision.kind === "clear") {
      if (deps.expectedLastDecisionAt !== undefined) {
        if (item.lastHumanDecisionAt === null) return reviewed(item.status);
        if (item.lastHumanDecisionAt.toISOString() !== deps.expectedLastDecisionAt) {
          return { ok: false, error: { code: "conflict", message: "A newer decision is available. Reload the review before clearing it." } };
        }
      }
      if (item.pinnedShared) await tx.update(pastQuestion).set({ pinnedShared: false }).where(eq(pastQuestion.questionId, questionId));
      return reviewed(await clearHumanKeyEvidenceTx(tx, questionId, now));
    }

    // A repeated submission is a read of the prior result. It must not consume a newer report.
    if (deps.requestId !== undefined) {
      const [prior] = await tx.select({ questionId: questionKeyEvidence.questionId, actorId: questionKeyEvidence.actorId, source: questionKeyEvidence.source })
        .from(questionKeyEvidence).where(eq(questionKeyEvidence.id, deps.requestId));
      if (prior !== undefined) {
        return prior.questionId === questionId && prior.actorId === active.userId && prior.source === "human"
          ? reviewed(item.status) : invalid("This submission has expired. Reload the review and try again.");
      }
    }

    const note = decision.note?.trim() ?? "";
    if (note.length > 1000 || (decision.kind === "dispute" && note === "")) {
      return invalid("Enter a note of 1 to 1,000 characters to keep an answer disputed. A verification note is optional.");
    }
    const value = decision.kind === "verify" ? validateReviewValue(item, decision.value) : null;
    if (decision.kind === "verify" && value === null) {
      return invalid("Enter a valid answer or marking points for this question.");
    }
    const pin = decision.kind === "verify" && decision.holdsMarkScheme;
    if (pin && !(item.canPin || item.pinnedShared)) {
      return invalid("Only a past-paper question already shared by a student can be pinned.");
    }

    await tx.update(questionReport).set({ status: "reviewed", reviewer: auditor, reviewedAt: now })
      .where(and(sql`${questionReport.questionId} in ${questionFamily(questionId)}`, eq(questionReport.status, "open"), eq(questionReport.reason, "wrong_answer")));
    const { evidenceId, resolution } = await addKeyEvidenceTx(tx, {
      questionId,
      source: "human",
      verdict: decision.kind,
      value,
      note: note || null,
      actorId: active.userId,
      actorRole: active.kind,
    }, now, deps.requestId);
    if (resolution.evidence_ids.includes(evidenceId) && item.pinnedShared !== pin) {
      await tx.update(pastQuestion).set({ pinnedShared: pin }).where(eq(pastQuestion.questionId, questionId));
    }
    return reviewed(resolution.status);
  });
}
