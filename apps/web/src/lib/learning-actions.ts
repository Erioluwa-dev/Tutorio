import { DOMAIN_HINTS, LEARNING_GOALS, LEVELS, MAX_OUTLINE_MODULES, normalizeTopic, OUTLINE_TOO_LONG_MESSAGE, OutlineSchema, outlineFingerprint, type CourseOutline } from "@tutorio/core";
import type { NewJob } from "@tutorio/db";
import { JOB_BUILD_COURSE, parseBuildCourseResult, type LearningError, type LearningErrorCode, type LearningService, type Result } from "@tutorio/learning";
import { z } from "zod";

/** What the UI sees from a mutation; never carries raw service messages. */
export type ActionResult<T> = { ok: true; value: T } | { ok: false; message: string };

/**
 * Why starting a course failed, in the terms the start-course screen designs for (U-001). Built on the server from
 * a service error code, so no provider or planner text ever reaches the screen.
 */
export interface CourseFailure {
  kind: "refused" | "limited" | "failed" | "generic";
  message: string;
  /** `refused`: supported topics closest to what was typed. */
  suggestions?: string[];
  /** `limited`: ISO time when another attempt becomes possible. */
  resetsAt?: string;
}

export interface FormState {
  error: string | null;
  /** Set only by the start-course form. */
  failure?: CourseFailure | null;
  /** Start-course: the job building a new topic's course, whose steps the page follows. */
  jobId?: string | null;
  /** Start-course: the job ended and the page asked how it went (so its steps are no longer shown as running). */
  finished?: boolean;
}

export const initialFormState: FormState = { error: null };

/** Topics with a hand-written course; typing one of these uses it instead of generating a course. */
export const AUTHORED_TOPICS: Readonly<Record<string, string>> = { recursion: "recursion" };

export const GOAL_LABELS: Record<(typeof LEARNING_GOALS)[number], string> = {
  exam: "Preparing for an exam",
  class: "Keeping up with a class",
  work: "For work or a project",
  curiosity: "Just curious",
};

export const LEVEL_LABELS: Record<(typeof LEVELS)[number], string> = {
  beginner: "Beginner",
  intermediate: "Intermediate",
  advanced: "Advanced",
};

const FRIENDLY: Record<LearningErrorCode, string> = {
  not_found: "We could not find that. It may have been removed.",
  curriculum_not_found: "That topic is not available yet.",
  invalid_target: "That concept cannot be started right now.",
  invalid_input: "Please check your answer and try again.",
  invalid_action: "That step is not available right now. We refreshed the page for you.",
  wrong_question: "That question is no longer current. We refreshed the page for you.",
  confirmation_required: "Please confirm before showing the full solution.",
  hint_limit: "You have used all the hints for this question.",
  hint_unavailable: "No further hint is available for this question.",
  conflict: "This screen was out of date, so we refreshed it. Please try again.",
  topic_not_supported: "We can't build a course on that one yet. For now Tutorio covers programming, maths, physics and chemistry.",
  generation_failed: "We couldn't build a reliable course for that topic. Try rephrasing it, or try again later.",
  outline_not_kept: "The course plan didn't keep your outline, so we didn't save it. Nothing was lost. Try again, or leave the outline out.",
  generation_limit: "You've reached the limit for course creation attempts in the last 24 hours. Previously created topics still work.",
  notes_locked: "Study notes unlock once you've started developing this concept. Keep practicing.",
  notes_limit: "You've reached today's limit for study notes. Try again tomorrow.",
  tutor_unavailable: "The tutor can't reply right now. Try again in a moment, or use a hint.",
  report_limit: "You've sent a lot of reports today. Thank you; we'll look at them before you send more.",
  review_unavailable: "Nothing is ready to review right now. Check back when your next review is due.",
};

const GENERIC = "Something went wrong. Please try again.";
const SIGNED_OUT = "Your session has ended. Please sign in again.";
const INVALID_FORM = "Please check the form and try again.";

export function friendlyMessage(code: LearningErrorCode): string {
  // Widened so a code added to the service later still gets a safe message.
  const known: Partial<Record<string, string>> = FRIENDLY;
  return known[code] ?? GENERIC;
}

/** Codes after which the on-screen view is stale and should be reloaded. */
export function shouldRefresh(code: LearningErrorCode): boolean {
  return code === "conflict" || code === "invalid_action" || code === "wrong_question";
}

export type Outcome<T> = ActionResult<T> & { refresh?: boolean; failure?: CourseFailure };

function failure(error: LearningError): Outcome<never> {
  return { ok: false, message: friendlyMessage(error.code), refresh: shouldRefresh(error.code) };
}

/** The details a finished course job keeps about why it built nothing: a code, and only the data that code needs. */
export interface StoredFailure {
  code: string;
  resetsAt?: string | undefined;
  suggestions?: string[] | undefined;
}

/** The start-course failure states: refused, daily limit, generation failed. Anything else stays a plain message. */
export function courseFailure({ code, resetsAt, suggestions }: StoredFailure): CourseFailure {
  const message = friendlyMessage(code as LearningErrorCode);
  switch (code) {
    case "topic_not_supported":
      return { kind: "refused", message, suggestions: suggestions ?? [] };
    case "generation_limit":
      return { kind: "limited", message, ...(resetsAt !== undefined && { resetsAt }) };
    case "generation_failed":
    case "outline_not_kept":
      return { kind: "failed", message };
    default:
      return { kind: "generic", message };
  }
}

const CREDITS_LIMITED = "You don't have enough credits to build a new course right now. Courses you already built keep working.";

function fromResult<T, U>(result: Result<T>, map: (value: T) => U): Outcome<U> {
  return result.ok ? { ok: true, value: map(result.value) } : failure(result.error);
}

const invalid = (): Outcome<never> => ({ ok: false, message: INVALID_FORM });

// --- Authentication -------------------------------------------------------

export interface SessionLike {
  user: { id: string };
}

export type Authenticated<T> = { authenticated: true; outcome: Outcome<T> } | { authenticated: false };

/** The only source of a user id: the server-side session, never client input. */
export async function withUser<T>(
  getSession: () => Promise<SessionLike | null>,
  run: (userId: string) => Promise<Outcome<T>>,
): Promise<Authenticated<T>> {
  const session = await getSession();
  if (session === null) return { authenticated: false };
  return { authenticated: true, outcome: await run(session.user.id) };
}

export const signedOutMessage = SIGNED_OUT;

// --- Input schemas (unknown keys, such as a client-supplied userId, are stripped) ---

const confidence = z.enum(["low", "medium", "high"]);

/** The most JSON the outline caps allow (50 modules, 100 topics each, 120 characters per title), with room for quoting. */
const MAX_OUTLINE_JSON = 800_000;
const id = z.string().trim().min(1).max(200);

const startCourseSchema = z.object({
  topic: z.string().trim().min(2).max(200),
  goal: z.enum(LEARNING_GOALS),
  level: z.enum(LEVELS),
  selfReportedConfidence: confidence,
  /** Optional: which kind of subject this is. Used to suggest the closest supported topic if the request is refused. */
  domainHint: z.enum(DOMAIN_HINTS).optional(),
  targetDate: z
    .string()
    .trim()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .optional(),
  /** The confirmed outline as JSON text from a hidden field. It is parsed and checked again on the server, never trusted. */
  outline: z.string().optional(),
});

const BAD_OUTLINE = "We couldn't use that outline. Paste it again and press \u201CUse this outline\u201D, or leave it out.";

/** Reads the form's outline field; "none" when it was not sent, "bad" when it is not valid JSON or breaks the caps. */
function readOutline(text: string | undefined): CourseOutline | "none" | "bad" {
  if (text === undefined) return "none";
  // Checked before parsing so a huge body is never parsed; the caps below still bound what a small one can hold.
  if (text.length > MAX_OUTLINE_JSON) return "bad";
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    // Not JSON at all: a hand-made request, not something the form sends. The caller shows a plain message.
    return "bad";
  }
  const parsed = OutlineSchema.safeParse(json);
  return parsed.success ? parsed.data : "bad";
}

const MAX_TARGET_YEARS = 5;

// "I don't know" needs neither an answer nor a confidence rating, so it is checked first.
const answerSchema = z.union([
  z
    .object({ questionId: id, dontKnow: z.literal("1") })
    .transform((v) => ({ questionId: v.questionId, response: "", selfReportedConfidence: "low" as const, dontKnow: true })),
  z.object({
    questionId: id,
    response: z.string().max(4000).refine((value) => value.trim() !== ""),
    selfReportedConfidence: confidence,
    // Optional working, one step per line (T-010); the service caps lines and length again.
    working: z.string().max(5000).optional(),
  }),
]);

// The service caps the message and history again; these limits only reject obviously bad input early.
const tutorSchema = z.object({
  message: z.string().trim().min(1).max(1000),
  history: z
    .array(z.object({ from: z.enum(["student", "tutor"]), text: z.string().max(2000) }))
    .max(40),
});

const hintSchema = z.object({ questionId: id, confirmFullSolution: z.boolean().optional() });
const startSessionSchema = z.object({ courseId: id, targetConceptId: id.optional() });
const sessionIdSchema = id;
const notesSchema = z.object({ courseId: id, conceptId: id });
const reviewSchema = z.object({ courseId: id });
const reportSchema = z.object({
  questionId: id,
  reason: z.enum(["wrong_answer", "unclear", "typo", "other"]),
  note: z.string().trim().max(500).optional(),
});

const contentReportCommon = {
  reason: z.enum(["incorrect", "unclear", "other"]),
  note: z.string().trim().max(500).optional(),
  // The service cuts this to its own cap; this only rejects an absurd payload.
  excerpt: z.string().trim().max(4000).optional(),
};
const contentReportSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.enum(["teaching", "feedback", "tutor"]), sessionId: id, conceptId: id, ...contentReportCommon }),
  z.object({ kind: z.literal("notes"), courseId: id, conceptId: id, ...contentReportCommon }),
]);

/** Empty form fields arrive as "" and mean "not provided". */
export function formToObject(form: FormData): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of form.entries()) {
    if (typeof value === "string" && value !== "") out[key] = value;
  }
  return out;
}

// --- Testable operations: userId + untrusted input ---------------------------

/** What the start-course flows need of the job queue; the web wiring backs it with the database. */
export interface CourseJobRow {
  kind: string;
  status: string;
  lastError: string | null;
  result: Record<string, unknown> | null;
}

export interface CourseJobs {
  enqueue(input: NewJob): Promise<{ id: string; created: boolean }>;
  /** Only the owner's own job; null for anyone else's, so a job id guessed by another student reads as missing. */
  get(userId: string, jobId: string): Promise<CourseJobRow | null>;
}

/** A hand-written course opens a session at once; any other topic is built by a job the page then follows. */
export type StartCourseResult = { sessionId: string } | { jobId: string };

export async function startCourseFlow(
  learning: LearningService,
  jobs: Pick<CourseJobs, "enqueue">,
  userId: string,
  raw: unknown,
  now: () => Date = () => new Date(),
): Promise<Outcome<StartCourseResult>> {
  const parsed = startCourseSchema.safeParse(raw);
  if (!parsed.success) return invalid();
  const { topic, goal, level, selfReportedConfidence, targetDate, domainHint } = parsed.data;
  const read = readOutline(parsed.data.outline);
  if (read === "bad") return { ok: false, message: BAD_OUTLINE };
  const outline = read === "none" ? undefined : read;
  // Refused before anything is queued: each module costs question writing on one job's credit hold.
  if (outline !== undefined && outline.modules.length > MAX_OUTLINE_MODULES) return { ok: false, message: OUTLINE_TOO_LONG_MESSAGE };
  const date = targetDate === undefined ? undefined : new Date(`${targetDate}T00:00:00.000Z`);
  if (date !== undefined && (Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== targetDate)) return invalid();
  if (date !== undefined) {
    // A date that has already passed, or one years away, is a typo rather than a plan.
    const today = new Date(now().toISOString().slice(0, 10) + "T00:00:00.000Z");
    const latest = new Date(today);
    latest.setUTCFullYear(latest.getUTCFullYear() + MAX_TARGET_YEARS);
    if (date < today || date > latest) return { ok: false, message: "Pick a target date from today up to five years away." };
  }
  const dated = date === undefined ? {} : { targetDate: date };

  const authored = AUTHORED_TOPICS[normalizeTopic(topic)];
  if (authored !== undefined) {
    const course = await learning.startCourse(userId, { curriculumSlug: authored, selfReportedConfidence, level, ...dated });
    if (!course.ok) return failure(course.error);
    return fromResult(await learning.startSession(userId, { courseId: course.value }), (sessionId) => ({ sessionId }));
  }
  try {
    // One live build per student and topic: a double click gets the job already running. The owner is the signed-in
    // user, never a form field. One attempt only: a retry would use another of the student's daily course attempts.
    const queued = await jobs.enqueue({
      kind: JOB_BUILD_COURSE,
      // A different outline for the same topic is a different build, so it gets its own key.
      dedupeKey: `${userId}:${normalizeTopic(topic)}${outline === undefined ? "" : `:${outlineFingerprint(outline)}`}`,
      userId,
      maxAttempts: 1,
      payload: { topic, goal, level, selfReportedConfidence, ...(domainHint !== undefined && { domainHint }), ...(date !== undefined && { targetDate: date.toISOString() }), ...(outline !== undefined && { outline }) },
    });
    return { ok: true, value: { jobId: queued.id } };
  } catch (error) {
    // The queue could not be written; the student can try again. Only the error's name is logged: its message may carry connection details.
    console.error(JSON.stringify({ event: "course.enqueue_failed", error: error instanceof Error ? error.name : "unknown" }));
    return { ok: false, message: GENERIC };
  }
}

const jobIdSchema = z.object({ jobId: id });

const failed = (details: CourseFailure): Outcome<never> => ({ ok: false, message: details.message, failure: details });

/**
 * Called when the page's stream says the build job ended: starts the session on the course it made, or returns why it
 * made none. Reads only the signed-in student's own job, and only what the job stored (codes, ids and topic names).
 */
export async function finishCourseFlow(learning: LearningService, jobs: Pick<CourseJobs, "get">, userId: string, raw: unknown): Promise<Outcome<string>> {
  const parsed = jobIdSchema.safeParse(raw);
  if (!parsed.success) return invalid();
  const row = await jobs.get(userId, parsed.data.jobId);
  // The same answer for another student's job and a missing one, so job ids cannot be probed.
  if (row === null || row.kind !== JOB_BUILD_COURSE) return { ok: false, message: friendlyMessage("not_found") };
  if (row.status === "queued" || row.status === "running") return { ok: false, message: "Your course is still being prepared. Please wait a moment." };
  if (row.status !== "succeeded") {
    if (row.lastError === "credits_limited") return failed({ kind: "limited", message: CREDITS_LIMITED });
    return failed(courseFailure({ code: row.status === "failed" ? "generation_failed" : "cancelled" }));
  }
  const stored = parseBuildCourseResult(row.result);
  if (stored === null) return failed(courseFailure({ code: "unknown" }));
  if (!stored.ok) return failed(courseFailure(stored));
  return fromResult(await learning.startSession(userId, { courseId: stored.courseId, targetConceptId: stored.targetConceptId }), (sessionId) => sessionId);
}

export async function startSessionFlow(
  learning: LearningService,
  userId: string,
  raw: unknown,
): Promise<Outcome<string>> {
  const parsed = startSessionSchema.safeParse(raw);
  if (!parsed.success) return invalid();
  const { courseId, targetConceptId } = parsed.data;
  return fromResult(
    await learning.startSession(userId, { courseId, ...(targetConceptId === undefined ? {} : { targetConceptId }) }),
    (v) => v,
  );
}

export async function submitAnswerFlow(
  learning: LearningService,
  userId: string,
  sessionId: unknown,
  raw: unknown,
): Promise<Outcome<null>> {
  const sid = sessionIdSchema.safeParse(sessionId);
  const parsed = answerSchema.safeParse(raw);
  if (!sid.success || !parsed.success) return invalid();
  return fromResult(await learning.submitAnswer(userId, sid.data, parsed.data), () => null);
}

export async function askTutorFlow(
  learning: LearningService,
  userId: string,
  sessionId: unknown,
  raw: unknown,
): Promise<Outcome<{ reply: string }>> {
  const sid = sessionIdSchema.safeParse(sessionId);
  const parsed = tutorSchema.safeParse(raw);
  if (!sid.success || !parsed.success) return invalid();
  return fromResult(await learning.askTutor(userId, sid.data, parsed.data), (v) => ({ reply: v.reply }));
}

export async function requestHintFlow(
  learning: LearningService,
  userId: string,
  sessionId: unknown,
  raw: unknown,
): Promise<Outcome<{ level: number; text: string }>> {
  const sid = sessionIdSchema.safeParse(sessionId);
  const parsed = hintSchema.safeParse(raw);
  if (!sid.success || !parsed.success) return invalid();
  const { questionId, confirmFullSolution } = parsed.data;
  return fromResult(
    await learning.requestHint(userId, sid.data, {
      questionId,
      ...(confirmFullSolution === undefined ? {} : { confirmFullSolution }),
    }),
    (h) => ({ level: h.level, text: h.text }),
  );
}

export async function startReviewFlow(learning: LearningService, userId: string, raw: unknown): Promise<Outcome<string>> {
  const parsed = reviewSchema.safeParse(raw);
  if (!parsed.success) return invalid();
  return fromResult(await learning.startReview(userId, { courseId: parsed.data.courseId }), (v) => v);
}

export async function reportQuestionFlow(
  learning: LearningService,
  userId: string,
  sessionId: unknown,
  raw: unknown,
): Promise<Outcome<null>> {
  const sid = sessionIdSchema.safeParse(sessionId);
  const parsed = reportSchema.safeParse(raw);
  if (!sid.success || !parsed.success) return invalid();
  const { questionId, reason, note } = parsed.data;
  return fromResult(await learning.reportQuestion(userId, sid.data, { questionId, reason, ...(note === undefined || note === "" ? {} : { note }) }), () => null);
}

/** A report of a mistake in teaching, feedback, a tutor reply or a study note. Only known fields reach the service. */
export async function reportContentFlow(learning: LearningService, userId: string, raw: unknown): Promise<Outcome<null>> {
  const parsed = contentReportSchema.safeParse(raw);
  if (!parsed.success) return invalid();
  const { note, excerpt, reason } = parsed.data;
  const extras = { reason, ...(note === undefined || note === "" ? {} : { note }), ...(excerpt === undefined || excerpt === "" ? {} : { excerpt }) };
  const input =
    parsed.data.kind === "notes"
      ? { kind: "notes" as const, courseId: parsed.data.courseId, conceptId: parsed.data.conceptId, ...extras }
      : { kind: parsed.data.kind, sessionId: parsed.data.sessionId, conceptId: parsed.data.conceptId, ...extras };
  return fromResult(await learning.reportContent(userId, input), () => null);
}

export type SessionStep = "continue" | "pause" | "resume";

export async function requestNotesFlow(
  learning: LearningService,
  userId: string,
  raw: unknown,
): Promise<Outcome<null>> {
  const parsed = notesSchema.safeParse(raw);
  if (!parsed.success) return invalid();
  return fromResult(await learning.requestStudyNote(userId, parsed.data.courseId, parsed.data.conceptId), () => null);
}

export async function regenerateNotesFlow(
  learning: LearningService,
  userId: string,
  raw: unknown,
): Promise<Outcome<null>> {
  const parsed = notesSchema.safeParse(raw);
  if (!parsed.success) return invalid();
  const result = await learning.regenerateStudyNote(userId, parsed.data.courseId, parsed.data.conceptId);
  if (!result.ok && result.error.code === "generation_failed") {
    return { ok: false, message: "The rebuild failed. Your saved notes are still available." };
  }
  return fromResult(result, () => null);
}

export async function sessionStepFlow(
  learning: LearningService,
  userId: string,
  step: SessionStep,
  sessionId: unknown,
): Promise<Outcome<null>> {
  const sid = sessionIdSchema.safeParse(sessionId);
  if (!sid.success) return invalid();
  // A step that ends in an explanation leaves it to the teach endpoint, which streams it to the screen.
  const result = step === "continue" ? await learning.continue(userId, sid.data, { deferExplanation: true }) : await learning[step](userId, sid.data);
  return fromResult(result, () => null);
}
