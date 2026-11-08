import { submitQuestionReport, listUserAttempts, getCourse, getSession } from "@tutorio/db";
import { readExt } from "./ext";
import { fail, ok, type Env } from "./env";
import type { ReportQuestionInput, ReportReasonCode, Result } from "./types";

export const REPORT_REASONS: readonly ReportReasonCode[] = ["wrong_answer", "unclear", "typo", "other"];

/** Reports a student may file per rolling day. A real problem is rarely more than a few; this stops a flood. */
export const REPORTS_PER_DAY = 10;
export const MAX_REPORT_NOTE_CHARS = 500;
const DAY_MS = 86_400_000;

/** Removes control characters and surrounding space; the note is only ever shown to admins, escaped. */
function cleanNote(note: string | undefined): string | null {
  const text = (note ?? "").replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, "").trim();
  return text === "" ? null : text;
}

/**
 * Files a report for a question the student has actually been shown: the current or just-answered question of
 * their own session, or one they have attempted. The report stores the question id, a reason and the optional note;
 * it does not change grading, mastery or what the student sees next.
 */
export async function fileQuestionReport(env: Env, userId: string, sessionId: string, input: ReportQuestionInput): Promise<Result<{ created: boolean }>> {
  if (!REPORT_REASONS.includes(input.reason)) return fail("invalid_input", "unknown report reason");
  const note = cleanNote(input.note);
  if (note !== null && note.length > MAX_REPORT_NOTE_CHARS) return fail("invalid_input", "the note is too long");

  const stored = await getSession(env.db, userId, sessionId);
  if (stored === null) return fail("not_found", "session not found");
  const course = await getCourse(env.db, userId, stored.courseId);
  const curriculum = course === null ? null : await env.curriculum(course.curriculumSlug);
  if (curriculum === null || !curriculum.questions.some((q) => q.id === input.questionId)) return fail("not_found", "question not found");

  const ext = readExt(stored.state);
  const shown = new Set<string>();
  if (ext.question !== null) shown.add(ext.question.id);
  if (ext.feedback !== null) shown.add(ext.feedback.questionId);
  const item = ext.diagnostic?.items[ext.diagnostic.index];
  if (item !== undefined) shown.add(item.questionId);
  if (!shown.has(input.questionId)) {
    const answered = await listUserAttempts(env.db, userId);
    if (!answered.some((a) => a.questionId === input.questionId)) return fail("not_found", "question not found");
  }

  const now = env.now();
  const outcome = await submitQuestionReport(
    env.db,
    userId,
    { questionId: input.questionId, sessionId, reason: input.reason, note },
    { perDay: REPORTS_PER_DAY, since: new Date(now.getTime() - DAY_MS) },
    now,
  );
  switch (outcome) {
    case "created":
      return ok({ created: true });
    case "duplicate":
      return ok({ created: false });
    case "limit":
      return fail("report_limit", "daily report limit reached");
    case "not_found":
      return fail("not_found", "question not found");
  }
}
