import type { AttemptOutcome, MasteryResult, WorkingRecord } from "@tutorio/core";
import { canSeeQuestion, getAssignmentQuestionState, getExtractedGradingQuestion, getMasteryRecord, getQuestionConceptIds, listRetiredQuestionIds, lockPastQuestionModule, recordStandaloneAttempt, type StandaloneAttemptMode } from "@tutorio/db";
import { and, eq, isNull } from "drizzle-orm";
import { mockExam, mockExamItem } from "@tutorio/db";
import { fail, ok, type Env } from "./env";
import { applyFor } from "./progress";
import type { Result } from "./types";

/**
 * Evidence from outside the session state machine (C-5, D-18): past-paper practice, mocks and assignments. The
 * caller grades; this records the attempt and applies mastery in one transaction. Mastery reads the attempt through
 * the evidence contract (`listMasteryAttempts`), so an attempt on a question whose key does not count is stored but
 * never moves mastery, a mock attempt counts as a transfer item, and an answer given after a Help solution
 * (`maxHintLevel` 5) triggers the usual lockout.
 */

export type AttemptMode = "session" | StandaloneAttemptMode;

export interface EvidenceAttemptInput {
  questionId: string;
  conceptId: string;
  response: string;
  outcome: AttemptOutcome;
  gradedBy: "deterministic" | "llm";
  mode: Exclude<AttemptMode, "session">;
  maxHintLevel: number;
  expectedKeyVersion?: number;
  working?: WorkingRecord;
  reasoningQuality?: string;
  /** E-015 persists the evidence row and its mock-item link in one transaction. */
  mockItem?: { mockId: string; position: number };
}

const MODES: readonly EvidenceAttemptInput["mode"][] = ["past_paper", "mock", "assignment_guided", "assignment_help"];
const OUTCOMES: readonly AttemptOutcome[] = ["correct", "partially_correct", "incorrect", "insufficient_evidence"];
/** Same cap as a typed answer in a session. */
export const MAX_EVIDENCE_RESPONSE_CHARS = 4000;

export async function recordEvidenceAttempt(env: Env, userId: string, input: EvidenceAttemptInput): Promise<Result<{ attemptId: string; mastery: MasteryResult; mode: StandaloneAttemptMode }>> {
  if (!MODES.includes(input.mode)) return fail("invalid_input", "unknown attempt mode");
  if (!OUTCOMES.includes(input.outcome)) return fail("invalid_input", "unknown outcome");
  if (!Number.isInteger(input.maxHintLevel) || input.maxHintLevel < 0 || input.maxHintLevel > 5) return fail("invalid_input", "hint level must be 0 to 5");
  if (input.response.length > MAX_EVIDENCE_RESPONSE_CHARS) return fail("invalid_input", "the answer is too long");

  return env.db.transaction(async (tx) => {
    if (input.mockItem !== undefined) {
      if (input.mode !== "mock") return fail("invalid_input", "mock item evidence must use mock mode");
      const [exam] = await tx.select({ id: mockExam.id }).from(mockExam).where(and(
        eq(mockExam.id, input.mockItem.mockId), eq(mockExam.userId, userId), eq(mockExam.status, "submitted"),
      )).for("key share");
      const [stored] = await tx.select({ questionId: mockExamItem.questionId, response: mockExamItem.response, attemptId: mockExamItem.attemptId })
        .from(mockExamItem).where(and(eq(mockExamItem.mockId, input.mockItem.mockId), eq(mockExamItem.position, input.mockItem.position))).for("update");
      if (!exam || stored?.questionId !== input.questionId || stored.response !== input.response || stored.attemptId !== null) {
        return fail("conflict", "This mock answer has already been recorded.");
      }
    }
    if (input.expectedKeyVersion !== undefined) {
      const live = await getExtractedGradingQuestion(tx, userId, input.questionId, { lock: true });
      if (live === null) return fail("not_found", "question not found");
      if ((await listRetiredQuestionIds(tx)).includes(input.questionId)) return fail("not_found", "question not found");
      if (live.keyVersion !== input.expectedKeyVersion) return fail("conflict", "This question's answer changed. Reload the question and try again.");
    } else {
      await lockPastQuestionModule(tx, input.questionId);
      if (!(await canSeeQuestion(tx, userId, input.questionId)) || (await listRetiredQuestionIds(tx)).includes(input.questionId)) {
        return fail("not_found", "question not found");
      }
    }
    const conceptIds = await getQuestionConceptIds(tx, input.questionId);
    if (conceptIds === null) return fail("not_found", "question not found");
    if (!conceptIds.includes(input.conceptId)) return fail("invalid_input", "the question is not about that concept");
    // The Help viewer locks the same item before marking the solution viewed.
    const assignmentMode = input.mode === "assignment_guided" || input.mode === "assignment_help";
    const assignmentState = assignmentMode ? await getAssignmentQuestionState(tx, userId, input.questionId, true) : null;
    if (assignmentMode && assignmentState === null) return fail("not_found", "question not found");
    const mode = assignmentState === null
      ? input.mode
      : assignmentState.helpViewedAt === null ? "assignment_guided" : "assignment_help";
    const maxHintLevel = mode === "assignment_help" ? 5 : assignmentState?.hintsUsed ?? input.maxHintLevel;
    const row = await recordStandaloneAttempt(tx, userId, {
      questionId: input.questionId,
      conceptId: input.conceptId,
      response: input.response,
      outcome: input.outcome,
      gradedBy: input.gradedBy,
      mode,
      maxHintLevel,
      ...(input.working !== undefined && { working: input.working }),
      ...(input.reasoningQuality !== undefined && { reasoningQuality: input.reasoningQuality }),
      createdAt: env.now(),
    });
    if (input.mockItem !== undefined) {
      await tx.update(mockExamItem).set({ attemptId: row.id }).where(and(
        eq(mockExamItem.mockId, input.mockItem.mockId), eq(mockExamItem.position, input.mockItem.position), isNull(mockExamItem.attemptId),
      ));
    }
    const mastery = mode === "assignment_help"
      ? { state: (await getMasteryRecord(tx, userId, input.conceptId))?.state ?? "UNKNOWN", event: null } as const
      : await applyFor(env, tx, userId, input.conceptId, false);
    return ok({ attemptId: row.id, mastery, mode });
  });
}
