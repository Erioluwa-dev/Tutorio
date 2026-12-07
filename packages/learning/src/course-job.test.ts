import { describe, expect, test } from "bun:test";
import type { RunEvent } from "@tutorio/core";
import type { JobRow } from "@tutorio/db";
import type { JobContext } from "./jobs/runner";
import { JOB_BUILD_COURSE, createCourseJobHandlers, parseBuildCourseResult } from "./course-job";
import type { LearningError, LearningService, Result, StartTopicCourseInput } from "./types";

type Start = LearningService["startTopicCourse"];
type Course = { courseId: string; targetConceptId: string };

const at = new Date("2026-01-01T00:00:00Z");
const payload = { topic: "Newton's laws", goal: "class", level: "beginner", selfReportedConfidence: "low", domainHint: "physics" };

function row(over: Partial<JobRow> = {}): JobRow {
  return {
    id: "job-1",
    kind: JOB_BUILD_COURSE,
    dedupeKey: "u1:newton's laws",
    payload,
    userId: "u1",
    status: "running",
    attempts: 1,
    maxAttempts: 1,
    runAfter: at,
    lockedUntil: null,
    lastError: null,
    result: null,
    createdAt: at,
    updatedAt: at,
    ...over,
  };
}

const ctx = {} as JobContext;

function setup(start: Start) {
  const events: { userId: string; jobId: string; event: RunEvent }[] = [];
  const errors: unknown[] = [];
  const handler = createCourseJobHandlers({
    learning: { startTopicCourse: start },
    appendEvent: (userId, jobId, event) => {
      events.push({ userId, jobId, event });
      return Promise.resolve();
    },
    now: () => at,
    newId: () => "run-1",
    onTelemetryError: (failure) => errors.push(failure),
  })[JOB_BUILD_COURSE];
  if (handler === undefined) throw new Error("no handler");
  return { run: (r: JobRow = row()) => handler(r, ctx), events, errors };
}

const fails = (error: LearningError): Start => () => Promise.resolve({ ok: false, error });
const wins = (value: Course): Start => () => Promise.resolve({ ok: true, value } as Result<Course>);

describe("course.build handler", () => {
  test("success stores the course ids", async () => {
    const t = setup(wins({ courseId: "c1", targetConceptId: "k1" }));
    expect(await t.run()).toEqual({ ok: true, result: { ok: true, courseId: "c1", targetConceptId: "k1" } });
  });

  test("calls the service for the job's owner with the payload, not a client-supplied user", async () => {
    let seen: { userId: string; input: StartTopicCourseInput } | undefined;
    const t = setup((userId, input) => {
      seen = { userId, input };
      return Promise.resolve({ ok: true, value: { courseId: "c", targetConceptId: "k" } });
    });
    await t.run(row({ payload: { ...payload, targetDate: "2026-06-01T00:00:00.000Z", userId: "evil" } }));
    expect(seen?.userId).toBe("u1");
    expect(seen?.input).toMatchObject({ topic: "Newton's laws", goal: "class", level: "beginner", selfReportedConfidence: "low" });
    expect(seen?.input.targetDate?.toISOString()).toBe("2026-06-01T00:00:00.000Z");
  });

  test("run events go to the job's owner through the trace, and a lost row never fails the work", async () => {
    const t = setup(async (_u, input) => {
      await input.trace?.emit({ runId: "r", parentId: null, kind: "stage", stage: "write_questions", state: "running", counts: { done: 0, total: 3 }, startedAt: at, finishedAt: null });
      return { ok: true, value: { courseId: "c", targetConceptId: "k" } };
    });
    await t.run();
    expect(t.events).toHaveLength(1);
    expect(t.events[0]).toMatchObject({ userId: "u1", jobId: "job-1", event: { stage: "write_questions" } });

    const lossy = createCourseJobHandlers({
      learning: {
        startTopicCourse: (_u, input) => {
          input.trace?.onError(new TypeError("db down"));
          return Promise.resolve({ ok: true, value: { courseId: "c", targetConceptId: "k" } });
        },
      },
      appendEvent: () => Promise.reject(new TypeError("db down")),
      now: () => at,
      newId: () => "x",
      onTelemetryError: (failure) => t.errors.push(failure),
    })[JOB_BUILD_COURSE];
    expect(await lossy?.(row(), ctx)).toMatchObject({ ok: true });
    expect(t.errors).toEqual([{ role: "job_event", traceId: "job-1", error: "TypeError" }]);
  });

  test("a refused topic stores the code and the closest supported topics, no message", async () => {
    const t = setup(fails({ code: "topic_not_supported", message: "stack at gen.ts: medieval castles", details: { domain: "other" } }));
    const out = await t.run(row({ payload: { ...payload, topic: "Newton's second law of motion", domainHint: "physics" } }));
    expect(out.ok).toBe(true);
    const result = out.ok ? out.result : undefined;
    expect(result).toMatchObject({ ok: false, code: "topic_not_supported" });
    expect(Array.isArray(result?.["suggestions"])).toBe(true);
    expect(JSON.stringify(result)).not.toContain("stack at");
    expect(JSON.stringify(result)).not.toContain("castles");
  });

  test("the daily limit stores when it resets", async () => {
    const t = setup(fails({ code: "generation_limit", message: "internal", details: { resetsAt: "2026-01-02T10:00:00.000Z" } }));
    expect(await t.run()).toEqual({ ok: true, result: { ok: false, code: "generation_limit", resetsAt: "2026-01-02T10:00:00.000Z" } });
  });

  test("a failed build stores only its code, and is not retried (a retry would use another daily attempt)", async () => {
    const t = setup(fails({ code: "generation_failed", message: "provider said: the secret prompt" }));
    expect(await t.run()).toEqual({ ok: true, result: { ok: false, code: "generation_failed" } });
  });

  test("a job without an owner or with a bad payload fails for good", async () => {
    const t = setup(wins({ courseId: "c", targetConceptId: "k" }));
    expect(await t.run(row({ userId: null }))).toEqual({ ok: false, code: "not_found", retry: false });
    expect(await t.run(row({ payload: { topic: "x" } }))).toEqual({ ok: false, code: "invalid_input", retry: false });
  });
});

describe("parseBuildCourseResult", () => {
  test("reads both shapes and rejects anything else", () => {
    expect(parseBuildCourseResult({ ok: true, courseId: "c", targetConceptId: "k" })).toEqual({ ok: true, courseId: "c", targetConceptId: "k" });
    expect(parseBuildCourseResult({ ok: false, code: "generation_limit", resetsAt: "2026-01-02T10:00:00.000Z" })).toEqual({ ok: false, code: "generation_limit", resetsAt: "2026-01-02T10:00:00.000Z" });
    expect(parseBuildCourseResult({ ok: false, code: "topic_not_supported", suggestions: ["a", "b"] })).toEqual({ ok: false, code: "topic_not_supported", suggestions: ["a", "b"] });
    expect(parseBuildCourseResult(null)).toBeNull();
    expect(parseBuildCourseResult({ ok: true })).toBeNull();
    expect(parseBuildCourseResult({ nope: 1 })).toBeNull();
  });
});
