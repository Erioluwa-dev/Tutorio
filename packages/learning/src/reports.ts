import { createHash } from "node:crypto";
import { canSeeQuestion, submitQuestionReport, submitContentReport, getStudyNote, listUserAttempts, getCourse, getSession } from "@tutorio/db";
import { readExt } from "./ext";
import { fail, ok, type Env } from "./env";
import type { ContentReportReasonCode, ReportContentInput, ReportQuestionInput, ReportReasonCode, Result } from "./types";

export const REPORT_REASONS: readonly ReportReasonCode[] = ["wrong_answer", "unclear", "typo", "other"];
export const CONTENT_REPORT_REASONS: readonly ContentReportReasonCode[] = ["incorrect", "unclear", "other"];
/** The reported part of a text. Longer selections are cut, not refused: the reviewer only needs enough to find it. */
export const MAX_REPORT_EXCERPT_CHARS = 600;

/** Reports a student may file per rolling day. A real problem is rarely more than a few; this stops a flood. */
export const REPORTS_PER_DAY = 10;
export const MAX_REPORT_NOTE_CHARS = 500;
const DAY_MS = 86_400_000;

/** Removes control characters and surrounding space; the note is only ever shown to admins, escaped. */
function cleanNote(note: string | undefined): string | null {
  const text = (note ?? "").replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, "").trim();
  return text === "" ? null : text;
}

function checkReport(input: ReportQuestionInput): Result<string | null> {
  if (!REPORT_REASONS.includes(input.reason)) return fail("invalid_input", "unknown report reason");
  const note = cleanNote(input.note);
  if (note !== null && note.length > MAX_REPORT_NOTE_CHARS) return fail("invalid_input", "the note is too long");
  return ok(note);
}

/**
 * Files a report for a question the student has actually been shown: the current or just-answered question of
 * their own session, or one they have attempted. The question may be one of the course's own or a past or
 * assignment item the student can see (E-006). A `wrong_answer` report disputes the question at once (D-15), so
 * selection stops serving it; other reasons change nothing about grading, mastery or what the student sees next.
 */
export async function fileQuestionReport(env: Env, userId: string, sessionId: string, input: ReportQuestionInput): Promise<Result<{ created: boolean }>> {
  const checked = checkReport(input);
  if (!checked.ok) return checked;
  const note = checked.value;

  const stored = await getSession(env.db, userId, sessionId);
  if (stored === null) return fail("not_found", "session not found");
  const course = await getCourse(env.db, userId, stored.courseId);
  const curriculum = course === null ? null : await env.curriculum(course.curriculumSlug);
  if (curriculum === null) return fail("not_found", "question not found");
  const inCourse = curriculum.questions.some((q) => q.id === input.questionId) || (await canSeeQuestion(env.db, userId, input.questionId));
  if (!inCourse) return fail("not_found", "question not found");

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
  // The dispute is stored; drop the cached copy so this course stops serving the question straight away.
  if (outcome === "created" && input.reason === "wrong_answer" && course !== null) env.forgetCurriculum(course.curriculumSlug);
  return questionOutcome(outcome);
}

const questionOutcome = (outcome: "created" | "duplicate" | "limit" | "not_found"): Result<{ created: boolean }> => {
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
};

/**
 * Files a report for a question shown outside a session (past-paper and assignment practice, E-005 and E-013): any
 * question the student can see. A `wrong_answer` report disputes it in the same transaction (D-15).
 */
export async function fileVisibleQuestionReport(env: Env, userId: string, input: ReportQuestionInput): Promise<Result<{ created: boolean }>> {
  const checked = checkReport(input);
  if (!checked.ok) return checked;
  if (!(await canSeeQuestion(env.db, userId, input.questionId))) return fail("not_found", "question not found");
  const now = env.now();
  const outcome = await submitQuestionReport(
    env.db,
    userId,
    { questionId: input.questionId, sessionId: null, reason: input.reason, note: checked.value },
    { perDay: REPORTS_PER_DAY, since: new Date(now.getTime() - DAY_MS) },
    now,
  );
  return questionOutcome(outcome);
}

const outcomeToResult = (outcome: "created" | "duplicate" | "limit" | "not_found"): Result<{ created: boolean }> => {
  switch (outcome) {
    case "created":
      return ok({ created: true });
    case "duplicate":
      return ok({ created: false });
    case "limit":
      return fail("report_limit", "daily report limit reached");
    case "not_found":
      return fail("not_found", "nothing to report");
  }
};

/**
 * Files a report that teaching text, feedback, a tutor reply or a study note is wrong (E-014). The student must own
 * the session or note, and the concept must belong to the course. Feedback can be reported only while it is the
 * session's current screen. The excerpt and note are stored as untrusted text for admins; nothing here reaches a model
 * or changes grading, mastery or what the student sees next.
 */
export async function fileContentReport(env: Env, userId: string, input: ReportContentInput): Promise<Result<{ created: boolean }>> {
  if (!CONTENT_REPORT_REASONS.includes(input.reason)) return fail("invalid_input", "unknown report reason");
  const note = cleanNote(input.note);
  if (note !== null && note.length > MAX_REPORT_NOTE_CHARS) return fail("invalid_input", "the note is too long");
  const excerpt = cleanNote(input.excerpt)?.slice(0, MAX_REPORT_EXCERPT_CHARS) ?? null;
  const now = env.now();
  const limit = { perDay: REPORTS_PER_DAY, since: new Date(now.getTime() - DAY_MS) };

  if (input.kind === "notes") {
    const course = await getCourse(env.db, userId, input.courseId);
    const curriculum = course === null ? null : await env.curriculum(course.curriculumSlug);
    if (curriculum === null || !curriculum.concepts.some((c) => c.id === input.conceptId)) return fail("not_found", "note not found");
    const stored = await getStudyNote(env.db, userId, input.conceptId, input.courseId);
    if (stored === null) return fail("not_found", "note not found");
    return outcomeToResult(
      await submitContentReport(
        env.db,
        userId,
        { kind: "notes", targetKey: `notes:${stored.id}`, sessionId: null, conceptId: input.conceptId, noteId: stored.id, excerpt, reason: input.reason, note },
        limit,
        now,
      ),
    );
  }

  const stored = await getSession(env.db, userId, input.sessionId);
  if (stored === null) return fail("not_found", "session not found");
  const course = await getCourse(env.db, userId, stored.courseId);
  const curriculum = course === null ? null : await env.curriculum(course.curriculumSlug);
  if (curriculum === null || !curriculum.concepts.some((c) => c.id === input.conceptId)) return fail("not_found", "concept not found");

  let targetKey: string;
  switch (input.kind) {
    case "teaching":
      targetKey = `teaching:${input.sessionId}:${input.conceptId}`;
      break;
    case "feedback": {
      const feedback = readExt(stored.state).feedback;
      if (feedback === null) return fail("not_found", "feedback not found");
      targetKey = `feedback:${feedback.attemptId}`;
      break;
    }
    case "tutor": {
      // Tutor replies are not stored (T-012), so the reported reply is the only record of what was said.
      if (excerpt === null) return fail("invalid_input", "the reply to report is missing");
      targetKey = `tutor:${input.sessionId}:${createHash("sha256").update(excerpt).digest("hex").slice(0, 16)}`;
      break;
    }
  }
  return outcomeToResult(
    await submitContentReport(
      env.db,
      userId,
      { kind: input.kind, targetKey, sessionId: input.sessionId, conceptId: input.conceptId, noteId: null, excerpt, reason: input.reason, note },
      limit,
      now,
    ),
  );
}
