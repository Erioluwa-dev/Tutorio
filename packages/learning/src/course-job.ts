import { DOMAIN_HINTS, LEARNING_GOALS, LEVELS, OutlineSchema, suggestSupportedTopics, type RunEvent } from "@tutorio/core";
import { z } from "zod";
import type { JobHandler } from "./jobs/runner";
import type { TelemetryErrorHandler } from "./run-telemetry";
import type { LearningService } from "./types";

/** A new-topic course built in the background (D-39) so the student can follow its steps. Named here, not in `jobs/`, so the credit table can list it. */
export const JOB_BUILD_COURSE = "course.build";

/**
 * What a finished `course.build` job stores in `job.result`: the new course's ids, or why none was built. Codes, ids and
 * topic names only; the service's own messages and anything the student typed never go in (the student's wording is
 * written from the code on the web side).
 */
export type BuildCourseResult =
  | { ok: true; courseId: string; targetConceptId: string }
  // The code is a plain string: a code added to the service later still gets a safe message in the web layer.
  | { ok: false; code: string; resetsAt?: string; suggestions?: string[] };

const resultSchema = z.union([
  z.object({ ok: z.literal(true), courseId: z.string().min(1), targetConceptId: z.string().min(1) }),
  z.object({ ok: z.literal(false), code: z.string().min(1), resetsAt: z.string().optional(), suggestions: z.array(z.string()).optional() }),
]);

/** Reads a stored job result; null when it is not one of the two shapes (for example a job that failed before storing one). */
export function parseBuildCourseResult(raw: unknown): BuildCourseResult | null {
  const parsed = resultSchema.safeParse(raw);
  if (!parsed.success) return null;
  const v = parsed.data;
  if (v.ok) return v;
  return { ok: false, code: v.code, ...(v.resetsAt !== undefined && { resetsAt: v.resetsAt }), ...(v.suggestions !== undefined && { suggestions: v.suggestions }) };
}

/** The request a `course.build` job carries; the owner is the job's own user, never a field here. */
export const buildCoursePayload = z.object({
  topic: z.string().trim().min(2).max(200),
  goal: z.enum(LEARNING_GOALS),
  level: z.enum(LEVELS),
  selfReportedConfidence: z.enum(["low", "medium", "high"]),
  domainHint: z.enum(DOMAIN_HINTS).optional(),
  /** ISO date-time. */
  targetDate: z.string().optional(),
  /** The student's confirmed outline, with the same caps as the web form. It rides in the payload only, never in a run event. */
  outline: OutlineSchema.optional(),
});

export interface CourseJobDeps {
  learning: Pick<LearningService, "startTopicCourse">;
  /** Writes one run event for the job's owner (the web wiring uses `appendJobEvent`). */
  appendEvent(userId: string, jobId: string, event: RunEvent): Promise<void>;
  now: () => Date;
  newId: () => string;
  onTelemetryError?: TelemetryErrorHandler;
}

/**
 * The handler for `course.build`. It runs `startTopicCourse` inside the runner's credit hold, so every model call is metered,
 * and gives it a trace that writes the steps for the student to follow. A refusal, the daily limit or a failed build is an
 * answer, not a crash: it is stored in `result` and the job succeeds, so it is never retried (a retry would use another of
 * the student's daily attempts). A failed build (`generation_failed`) is returned as a retryable failure instead: with one
 * attempt it ends as failed, but when every provider is out the runner pauses it rather than failing it. A missing owner or
 * a bad payload fails the job.
 */
export function createCourseJobHandlers(deps: CourseJobDeps): Record<string, JobHandler> {
  const build: JobHandler = async (job) => {
    const userId = job.userId;
    if (userId === null) return { ok: false, code: "not_found", retry: false };
    const request = buildCoursePayload.safeParse(job.payload);
    if (!request.success) return { ok: false, code: "invalid_input", retry: false };
    const { topic, goal, level, selfReportedConfidence, domainHint, targetDate, outline } = request.data;
    const date = targetDate === undefined ? undefined : new Date(targetDate);
    if (date !== undefined && Number.isNaN(date.getTime())) return { ok: false, code: "invalid_input", retry: false };

    const out = await deps.learning.startTopicCourse(userId, {
      topic,
      goal,
      level,
      selfReportedConfidence,
      ...(date !== undefined && { targetDate: date }),
      // One job, one daily attempt: a job resumed after a provider pause reserves under the same key.
      reservationKey: job.id,
      ...(outline !== undefined && { outline }),
      // Counts only, written for the job's owner so the page can show each step.
      trace: {
        emit: (event) => deps.appendEvent(userId, job.id, event),
        now: deps.now,
        newId: deps.newId,
        // A lost progress row never fails the build, but it is reported (ids and the error's name only).
        onError: (error) => {
          deps.onTelemetryError?.({ role: "job_event", traceId: job.id, error: error instanceof Error ? error.name : "unknown" });
        },
      },
    });
    if (out.ok) return { ok: true, result: { ok: true, courseId: out.value.courseId, targetConceptId: out.value.targetConceptId } satisfies BuildCourseResult };
    const { code, details } = out.error;
    // Retryable so the runner can pause the job when every provider is out (A-009, D-39). The job has one attempt, so any other
    // generation failure still ends as failed, which the web side shows as the generation-failed panel.
    if (code === "generation_failed") return { ok: false, code, retry: true };
    const stored: BuildCourseResult = {
      ok: false,
      code,
      ...(code === "generation_limit" && details?.resetsAt !== undefined && { resetsAt: details.resetsAt }),
      ...(code === "topic_not_supported" && { suggestions: suggestSupportedTopics(topic, domainHint ?? null) }),
    };
    return { ok: true, result: stored };
  };
  return { [JOB_BUILD_COURSE]: build };
}
