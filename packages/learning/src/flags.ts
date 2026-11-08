import { flagQuestions, type FlagAttempt, type QuestionFlag } from "@tutorio/core";
import { listAttemptsForFlagging, upsertQuestionFlags, type Db } from "@tutorio/db";
import { DONT_KNOW_RESPONSE } from "./content";

/** How far back the flagging job looks. Older attempts say little about a question as it is served today. */
export const FLAG_WINDOW_DAYS = 180;
const DAY_MS = 86_400_000;

export interface FlagRefresh {
  /** Everything the rules flagged this time, open or already decided. */
  flagged: QuestionFlag[];
  /** Flags now open for a person to look at (new or refreshed). */
  open: number;
}

/**
 * Recomputes the deterministic question flags (Q-003) from recorded attempts and queues them for review at /admin.
 * System-level, not user-scoped: it reads every student's attempts, keeps only counts, and writes no student data.
 * Run it on a schedule or from the admin screen; it is idempotent.
 */
export async function refreshQuestionFlags(db: Db, now: Date): Promise<FlagRefresh> {
  const rows = await listAttemptsForFlagging(db, new Date(now.getTime() - FLAG_WINDOW_DAYS * DAY_MS));
  const attempts: FlagAttempt[] = rows.map((r) => ({
    userId: r.userId,
    questionId: r.questionId,
    conceptId: r.conceptId,
    outcome: r.outcome,
    maxHintLevel: r.maxHintLevel,
    dontKnow: r.response === DONT_KNOW_RESPONSE,
  }));
  const flagged = flagQuestions(attempts);
  return { flagged, open: await upsertQuestionFlags(db, flagged, now) };
}
