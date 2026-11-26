import type { AttemptOutcome, MasteryResult, WorkingRecord } from "@tutorio/core";
import { canSeeQuestion, getAssignmentQuestionState, getMasteryRecord, getQuestionConceptIds, listRetiredQuestionIds, recordStandaloneAttempt, type StandaloneAttemptMode } from "@tutorio/db";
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
  working?: WorkingRecord;
  reasoningQuality?: string;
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

  if (!(await canSeeQuestion(env.db, userId, input.questionId))) return fail("not_found", "question not found");
  if ((await listRetiredQuestionIds(env.db)).includes(input.questionId)) return fail("not_found", "question not found");
  const conceptIds = await getQuestionConceptIds(env.db, input.questionId);
  if (conceptIds === null) return fail("not_found", "question not found");
  if (!conceptIds.includes(input.conceptId)) return fail("invalid_input", "the question is not about that concept");

  const value = await env.db.transaction(async (tx) => {
    // The Help viewer locks this same item row before writing help_viewed_at. Whichever operation wins
    // determines whether this answer is pre- or post-solution, even if Guided grading spent time in an LLM call.
    const assignmentMode = input.mode === "assignment_guided" || input.mode === "assignment_help";
    const assignmentState = assignmentMode ? await getAssignmentQuestionState(tx, userId, input.questionId, true) : null;
    if (assignmentMode && assignmentState === null) return null;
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
    const mastery = mode === "assignment_help"
      ? { state: (await getMasteryRecord(tx, userId, input.conceptId))?.state ?? "UNKNOWN", event: null } as const
      : await applyFor(env, tx, userId, input.conceptId, false);
    return { attemptId: row.id, mastery, mode };
  });
  if (value === null) return fail("not_found", "question not found");
  return ok(value);
}
