import { describe, expect, test } from "bun:test";
import type { RunEvent } from "@tutorio/core";
import { enqueueJob, getUserJob, user, type JobRow } from "@tutorio/db";
import { createTestDb } from "@tutorio/db/testing";
import { noteProviderExhausted } from "./jobs/provider-pause";
import { createJobRunner, type JobContext } from "./jobs/runner";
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
  test("the job id is the reservation key, so a resumed job reuses its one daily attempt", async () => {
    const seen: (string | undefined)[] = [];
    const t = setup((_u, input) => {
      seen.push(input.reservationKey);
      return Promise.resolve({ ok: true, value: { courseId: "c1", targetConceptId: "k1" } });
    });
    await t.run(row({ id: "job-7" }));
    expect(seen).toEqual(["job-7"]);
  });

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

  test("a payload outline reaches the service; a bad or oversized one fails the job without a call", async () => {
    let seen: StartTopicCourseInput | undefined;
    const t = setup((_u, input) => {
      seen = input;
      return Promise.resolve({ ok: true, value: { courseId: "c", targetConceptId: "k" } });
    });
    const outline = { modules: [{ title: "Forces", topics: ["Newton's second law"] }] };
    await t.run(row({ payload: { ...payload, outline } }));
    expect(seen?.outline).toEqual(outline);
    seen = undefined;
    const tooMany = { modules: Array.from({ length: 51 }, () => ({ title: "m", topics: [] })) };
    expect(await t.run(row({ payload: { ...payload, outline: tooMany } }))).toEqual({ ok: false, code: "invalid_input", retry: false });
    expect(seen).toBeUndefined();
  });

  test("outline_not_kept is stored as an answer, so the job is not retried", async () => {
    const t = setup(fails({ code: "outline_not_kept", message: "raw planner titles" }));
    expect(await t.run()).toEqual({ ok: true, result: { ok: false, code: "outline_not_kept" } });
  });

  test("the outline is never written to a run event", async () => {
    const t = setup(async (_u, input) => {
      await input.trace?.emit({ runId: "r", parentId: null, kind: "stage", stage: "plan", state: "running", counts: { done: 0, total: 1 }, startedAt: at, finishedAt: null });
      return { ok: true, value: { courseId: "c", targetConceptId: "k" } };
    });
    await t.run(row({ payload: { ...payload, outline: { modules: [{ title: "SECRET-TITLE", topics: [] }] } } }));
    expect(JSON.stringify(t.events)).not.toContain("SECRET-TITLE");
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

  test("a failed build is a retryable failure carrying only its code, so the runner can pause it when providers are out", async () => {
    const t = setup(fails({ code: "generation_failed", message: "provider said: the secret prompt" }));
    expect(await t.run()).toEqual({ ok: false, code: "generation_failed", retry: true });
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

describe("course.build through the runner", () => {
  async function runWith(start: Start) {
    const db = await createTestDb();
    await db.insert(user).values({ id: "u1", name: "U", email: "u1@example.com" });
    const handlers = createCourseJobHandlers({ learning: { startTopicCourse: start }, appendEvent: () => Promise.resolve(), now: () => at, newId: () => "run-1" });
    const runner = createJobRunner({ db, now: () => at, handlers });
    const { id } = await enqueueJob(db, { kind: JOB_BUILD_COURSE, userId: "u1", payload, maxAttempts: 1 }, at);
    const tick = await runner.tick({ limit: 1, budgetMs: 1000 });
    return { tick, row: await getUserJob(db, "u1", id) };
  }

  test("every provider out: the job is paused, not failed, and keeps its single attempt", async () => {
    const { tick, row } = await runWith(() => {
      noteProviderExhausted(); // what the gateway's `exhausted` answer does inside a watched job
      return Promise.resolve({ ok: false, error: { code: "generation_failed", message: "x" } });
    });
    expect(tick.failed).toBe(0);
    expect(row?.status).toBe("queued");
    expect(row?.lastError).toBe("provider_exhausted.1");
    // The pause raises the limit by one, so the claimed attempt is not spent.
    expect(row?.maxAttempts).toBe(2);
  });

  test("a failure that is not an outage ends as failed with its code", async () => {
    const { row } = await runWith(fails({ code: "generation_failed", message: "x" }));
    expect([row?.status, row?.lastError]).toEqual(["failed", "generation_failed"]);
  });
});
