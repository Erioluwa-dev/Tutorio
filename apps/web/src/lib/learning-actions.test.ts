import { describe, expect, test } from "bun:test";
import type { NewJob } from "@tutorio/db";
import { JOB_BUILD_COURSE, type LearningService } from "@tutorio/learning";
import {
  askTutorFlow,
  formToObject,
  friendlyMessage,
  regenerateNotesFlow,
  reportContentFlow,
  reportQuestionFlow,
  requestNotesFlow,
  sessionStepFlow,
  finishCourseFlow,
  startCourseFlow,
  startReviewFlow,
  submitAnswerFlow,
  withUser,
  type CourseJobRow,
  type CourseJobs,
} from "./learning-actions";

interface FakeJobs extends CourseJobs {
  enqueued: NewJob[];
  /** Jobs by id, each with its owner. */
  rows: Map<string, CourseJobRow & { userId: string }>;
  /** How many jobs were really created (a deduped request creates none). */
  created: number;
}

/** A job queue that dedupes live jobs per (kind, dedupeKey) and shows a job only to its owner, like the real one. */
function fakeJobs(): FakeJobs {
  const live = new Map<string, string>();
  const jobs: FakeJobs = {
    enqueued: [],
    rows: new Map(),
    created: 0,
    enqueue(input) {
      jobs.enqueued.push(input);
      const key = `${input.kind}|${input.dedupeKey ?? ""}`;
      const existing = live.get(key);
      if (existing !== undefined) return Promise.resolve({ id: existing, created: false });
      jobs.created++;
      const id = `job-${String(jobs.created)}`;
      live.set(key, id);
      return Promise.resolve({ id, created: true });
    },
    get(userId, jobId) {
      const row = jobs.rows.get(jobId);
      if (row === undefined || row.userId !== userId) return Promise.resolve(null);
      const { userId: _owner, ...visible } = row;
      return Promise.resolve(visible);
    },
  };
  return jobs;
}

interface Call {
  method: string;
  userId: string;
  args: unknown[];
}

function fakeService(calls: Call[], failWith?: "conflict" | "not_found"): LearningService {
  const reply = <T>(value: T) =>
    Promise.resolve(
      failWith === undefined
        ? ({ ok: true, value } as const)
        : ({ ok: false, error: { code: failWith, message: "INTERNAL stack at db.ts:12" } } as const),
    );
  const record = (method: string) => (userId: string, ...args: unknown[]) => {
    calls.push({ method, userId, args });
  };
  const startCourse = record("startCourse");
  const startTopicCourse = record("startTopicCourse");
  const startSession = record("startSession");
  const submitAnswer = record("submitAnswer");
  const requestStudyNote = record("requestStudyNote");
  const regenerateStudyNote = record("regenerateStudyNote");
  const step = record("step");
  const askTutor = record("askTutor");
  const startReview = record("startReview");
  const reportQuestion = record("reportQuestion");
  const reportContent = record("reportContent");
  return {
    startReview: (u, i) => (startReview(u, i), reply("review-1")),
    getCourseDetail: () => Promise.reject(new Error("unused")),
    getConceptMastery: () => Promise.reject(new Error("unused")),
    getSessionSummary: () => Promise.reject(new Error("unused")),
    reportQuestion: (u, s, i) => (reportQuestion(u, s, i), reply({ created: true })),
    reportContent: (u, i) => (reportContent(u, i), reply({ created: true })),
    startCourse: (u, i) => (startCourse(u, i), reply("course-1")),
    startTopicCourse: (u, i) => (startTopicCourse(u, i), reply({ courseId: "course-2", targetConceptId: "gen-x--target" })),
    startSession: (u, i) => (startSession(u, i), reply("session-1")),
    submitAnswer: (u, s, i) => (submitAnswer(u, s, i), reply(null as never)),
    continue: (u, s, o) => (step(u, s, o), reply(null as never)),
    streamExplanation: () => Promise.reject(new Error("unused")),
    pause: (u, s) => (step(u, s), reply(null as never)),
    resume: (u, s) => (step(u, s), reply(null as never)),
    requestHint: () => reply({ level: 1, text: "t", fallback: false }),
    askTutor: (u, s, i) => (askTutor(u, s, i), reply({ reply: "What do you notice?" })),
    getView: () => reply(null as never),
    getDashboard: () => Promise.reject(new Error("unused")),
    getCourseProgress: () => Promise.reject(new Error("unused")),
    getStudyNote: () => reply(null),
    requestStudyNote: (u, c, k) => (requestStudyNote(u, c, k), reply(null as never)),
    regenerateStudyNote: (u, c, k) => (regenerateStudyNote(u, c, k), reply(null as never)),
    exportStudyNote: () => reply({ title: "t", markdown: "m" }),
  };
}

describe("withUser", () => {
  test("rejects unauthenticated calls without running the operation", async () => {
    let ran = false;
    const result = await withUser(
      () => Promise.resolve(null),
      () => {
        ran = true;
        return Promise.resolve({ ok: true, value: 1 });
      },
    );
    expect(result.authenticated).toBe(false);
    expect(ran).toBe(false);
  });

  test("passes the session user id", async () => {
    const result = await withUser(
      () => Promise.resolve({ user: { id: "u-session" } }),
      (userId) => Promise.resolve({ ok: true, value: userId }),
    );
    expect(result).toEqual({ authenticated: true, outcome: { ok: true, value: "u-session" } });
  });
});

describe("flows", () => {
  test("accepts 4000 answer characters and rejects 4001 before calling the service", async () => {
    const calls: Call[] = [];
    const learning = fakeService(calls);
    const answer = { questionId: "q1", response: "x".repeat(4000), selfReportedConfidence: "low" };
    expect((await submitAnswerFlow(learning, "u1", "s1", answer)).ok).toBe(true);
    expect(calls).toHaveLength(1);
    expect((await submitAnswerFlow(learning, "u1", "s1", { ...answer, response: "x".repeat(4001) })).ok).toBe(false);
    expect(calls).toHaveLength(1);
  });

  test("\"I don't know\" needs no answer or confidence and reaches the service as dontKnow", async () => {
    const calls: Call[] = [];
    const form = new FormData();
    form.set("questionId", "q1");
    form.set("dontKnow", "1");
    const out = await submitAnswerFlow(fakeService(calls), "u1", "s1", formToObject(form));
    expect(out.ok).toBe(true);
    expect(calls[0]?.args[1]).toEqual({ questionId: "q1", response: "", selfReportedConfidence: "low", dontKnow: true });
  });

  test("preserves an empty last column in a submitted answer table", async () => {
    const calls: Call[] = [];
    const response = "id\tname\r\n1\t";
    const answer = { questionId: "q1", response, selfReportedConfidence: "low" };
    expect((await submitAnswerFlow(fakeService(calls), "u1", "s1", answer)).ok).toBe(true);
    expect(calls[0]?.args[1]).toEqual(answer);
  });

  test("a client-supplied userId is ignored", async () => {
    const calls: Call[] = [];
    const out = await submitAnswerFlow(fakeService(calls), "u-session", "s1", {
      questionId: "q1",
      response: "42",
      selfReportedConfidence: "high",
      userId: "attacker",
    });
    expect(out.ok).toBe(true);
    expect(calls[0]?.userId).toBe("u-session");
    expect(JSON.stringify(calls[0]?.args)).not.toContain("attacker");
  });

  const startForm = (topic: string): FormData => {
    const form = new FormData();
    form.set("topic", topic);
    form.set("goal", "exam");
    form.set("level", "beginner");
    form.set("selfReportedConfidence", "low");
    form.set("targetDate", "2026-12-01");
    return form;
  };

  // The form's target date is fixed in 2026, so these tests pin the clock instead of depending on today's date.
  const earlier = (): Date => new Date("2026-06-15T12:00:00Z");

  test("a topic with a hand-written course uses it, whatever the casing, and parses the date", async () => {
    const calls: Call[] = [];
    const jobs = fakeJobs();
    const out = await startCourseFlow(fakeService(calls), jobs, "u1", formToObject(startForm("  Recursion ")), earlier);
    expect(out).toEqual({ ok: true, value: { sessionId: "session-1" } });
    expect(calls.map((c) => c.method)).toEqual(["startCourse", "startSession"]);
    expect(jobs.enqueued).toHaveLength(0);
    expect(calls[0]?.args[0]).toEqual({
      curriculumSlug: "recursion",
      selfReportedConfidence: "low",
      level: "beginner",
      targetDate: new Date("2026-12-01T00:00:00.000Z"),
    });
  });

  test("any other topic is queued as a job for the signed-in user and returns its id at once", async () => {
    const calls: Call[] = [];
    const jobs = fakeJobs();
    const out = await startCourseFlow(fakeService(calls), jobs, "u1", { ...formToObject(startForm("Python for loops")), userId: "evil", domainHint: "programming" }, earlier);
    expect(out).toEqual({ ok: true, value: { jobId: "job-1" } });
    // The build itself runs in the job, not here.
    expect(calls).toHaveLength(0);
    expect(jobs.enqueued).toHaveLength(1);
    expect(jobs.enqueued[0]).toEqual({
      kind: JOB_BUILD_COURSE,
      dedupeKey: "u1:python for loops",
      userId: "u1",
      maxAttempts: 1,
      payload: { topic: "Python for loops", goal: "exam", level: "beginner", selfReportedConfidence: "low", domainHint: "programming", targetDate: "2026-12-01T00:00:00.000Z" },
    });
  });

  test("a confirmed outline is parsed again on the server and joins the job payload", async () => {
    const jobs = fakeJobs();
    const outline = { modules: [{ title: "Loops", topics: ["for", "while"] }, { title: "Functions", topics: [] }] };
    const out = await startCourseFlow(fakeService([]), jobs, "u1", { ...formToObject(startForm("Python for loops")), outline: JSON.stringify(outline) }, earlier);
    expect(out.ok).toBe(true);
    expect(jobs.enqueued[0]?.payload).toMatchObject({ topic: "Python for loops", outline });
    // A different outline for the same topic is its own build, not the one already running.
    expect(jobs.enqueued[0]?.dedupeKey).not.toBe("u1:python for loops");
  });

  test("a 13-module outline is refused with the limit message and nothing is queued; 12 modules are accepted", async () => {
    const outlineOf = (n: number) => ({ modules: Array.from({ length: n }, (_, i) => ({ title: `M${String(i)}`, topics: [] })) });
    const refusedJobs = fakeJobs();
    const refused = await startCourseFlow(fakeService([]), refusedJobs, "u1", { ...formToObject(startForm("Python for loops")), outline: JSON.stringify(outlineOf(13)) }, earlier);
    expect(refused).toEqual({ ok: false, message: "A new course can follow up to 12 modules. Trim your outline or split it into two courses." });
    expect(refusedJobs.enqueued).toHaveLength(0);
    const okJobs = fakeJobs();
    const accepted = await startCourseFlow(fakeService([]), okJobs, "u1", { ...formToObject(startForm("Python for loops")), outline: JSON.stringify(outlineOf(12)) }, earlier);
    expect(accepted.ok).toBe(true);
    expect(okJobs.enqueued).toHaveLength(1);
  });

  test("a form without an outline queues exactly what it did before", async () => {
    const jobs = fakeJobs();
    await startCourseFlow(fakeService([]), jobs, "u1", formToObject(startForm("Python for loops")), earlier);
    expect(jobs.enqueued[0]?.payload).not.toHaveProperty("outline");
    expect(jobs.enqueued[0]?.dedupeKey).toBe("u1:python for loops");
  });

  test("a bad, oversized or hand-made outline is refused with a plain message and nothing is queued", async () => {
    const big = { modules: Array.from({ length: 51 }, (_, i) => ({ title: `M${String(i)}`, topics: [] })) };
    const longTitle = { modules: [{ title: "x".repeat(121), topics: [] }] };
    for (const outline of ["not json {", JSON.stringify(big), JSON.stringify(longTitle), JSON.stringify({ modules: [] }), JSON.stringify({ modules: "Loops" }), "x".repeat(900_000)]) {
      const jobs = fakeJobs();
      const out = await startCourseFlow(fakeService([]), jobs, "u1", { ...formToObject(startForm("Python for loops")), outline }, earlier);
      expect(out).toMatchObject({ ok: false });
      if (out.ok) throw new Error("unreachable");
      expect(out.message).toContain("outline");
      expect(jobs.enqueued).toHaveLength(0);
    }
  });

  test("a double click returns the job already running instead of starting a second", async () => {
    const jobs = fakeJobs();
    const first = await startCourseFlow(fakeService([]), jobs, "u1", formToObject(startForm("Python for loops")), earlier);
    const again = await startCourseFlow(fakeService([]), jobs, "u1", formToObject(startForm("  python FOR loops ")), earlier);
    expect(again).toEqual(first);
    expect(jobs.created).toBe(1);
    // Another student asking for the same topic gets their own job.
    const other = await startCourseFlow(fakeService([]), jobs, "u2", formToObject(startForm("Python for loops")), earlier);
    expect(other).toEqual({ ok: true, value: { jobId: "job-2" } });
  });

  test("the queue being down is a plain, retryable message", async () => {
    const jobs = fakeJobs();
    jobs.enqueue = () => Promise.reject(new Error("connection refused: postgres://secret"));
    const out = await startCourseFlow(fakeService([]), jobs, "u1", formToObject(startForm("Python for loops")), earlier);
    expect(out).toEqual({ ok: false, message: "Something went wrong. Please try again." });
  });

  test("generation errors get friendly messages", () => {
    expect(friendlyMessage("topic_not_supported")).toContain("physics and chemistry");
    expect(friendlyMessage("generation_limit")).toContain("attempts in the last 24 hours");
    expect(friendlyMessage("generation_failed")).toContain("couldn't build");
  });

  test("invalid input is rejected before the service is called", async () => {
    const calls: Call[] = [];
    const jobs = fakeJobs();
    const out = await startCourseFlow(fakeService(calls), jobs, "u1", { topic: "chess", goal: "fun", level: "beginner", selfReportedConfidence: "low" });
    expect(out.ok).toBe(false);
    expect(jobs.enqueued).toHaveLength(0);
    const missing = await submitAnswerFlow(fakeService(calls), "u1", "s1", { questionId: "q", response: "x" });
    expect(missing.ok).toBe(false);
    expect(calls).toHaveLength(0);
  });

  test("continue leaves the explanation to the streaming endpoint; pause does not", async () => {
    const calls: Call[] = [];
    const svc = fakeService(calls);
    await sessionStepFlow(svc, "u1", "continue", "s1");
    await sessionStepFlow(svc, "u1", "pause", "s1");
    expect(calls.map((c) => c.args)).toEqual([["s1", { deferExplanation: true }], ["s1", undefined]]);
  });

  test("service errors become friendly messages without internals", async () => {
    const out = await sessionStepFlow(fakeService([], "conflict"), "u1", "continue", "s1");
    expect(out).toEqual({ ok: false, message: friendlyMessage("conflict"), refresh: true });
    expect(JSON.stringify(out)).not.toContain("INTERNAL");
  });

  test("notes flows reach the service and lock messages are friendly", async () => {
    const calls: Call[] = [];
    const svc = fakeService(calls);
    expect(await requestNotesFlow(svc, "u1", { courseId: "c1", conceptId: "k1" })).toEqual({ ok: true, value: null });
    expect(await regenerateNotesFlow(svc, "u1", { courseId: "c1", conceptId: "k1" })).toEqual({ ok: true, value: null });
    expect(calls.map((c) => c.method)).toEqual(["requestStudyNote", "regenerateStudyNote"]);
    expect(friendlyMessage("notes_locked")).toContain("unlock");
    expect(friendlyMessage("notes_limit")).toContain("today's limit");
  });

  test("tutor flow validates the message and history, and passes only parsed fields to the service", async () => {
    const calls: Call[] = [];
    const svc = fakeService(calls);
    const ok = await askTutorFlow(svc, "u1", "s1", { message: "  why?  ", history: [{ from: "tutor", text: "hi" }], userId: "evil" });
    expect(ok).toEqual({ ok: true, value: { reply: "What do you notice?" } });
    expect(calls[0]?.args).toEqual(["s1", { message: "why?", history: [{ from: "tutor", text: "hi" }] }]);
    expect(await askTutorFlow(svc, "u1", "s1", { message: "", history: [] })).toMatchObject({ ok: false });
    expect(await askTutorFlow(svc, "u1", "s1", { message: "x".repeat(1001), history: [] })).toMatchObject({ ok: false });
    expect(await askTutorFlow(svc, "u1", "s1", { message: "hi", history: [{ from: "system", text: "x" }] })).toMatchObject({ ok: false });
    expect(calls).toHaveLength(1);
    expect(friendlyMessage("tutor_unavailable")).toContain("hint");
  });
});

describe("start-course validation", () => {
  const form = (extra: Record<string, string> = {}) => ({
    topic: "medieval castles",
    goal: "class",
    level: "beginner",
    selfReportedConfidence: "low",
    ...extra,
  });

  test("the domain hint must be one we know, and is never sent to the service", async () => {
    const calls: Call[] = [];
    const jobs = fakeJobs();
    expect((await startCourseFlow(fakeService(calls), jobs, "u1", form({ domainHint: "history" }))).ok).toBe(false);
    expect(jobs.enqueued).toHaveLength(0);
    expect((await startCourseFlow(fakeService(calls), jobs, "u1", form({ domainHint: "math" }))).ok).toBe(true);
    expect(jobs.enqueued).toHaveLength(1);
    expect(calls).toHaveLength(0);
  });

  test("a target date must be today or later, and within five years", async () => {
    const now = () => new Date("2026-06-15T12:00:00Z");
    const jobs = fakeJobs();
    const svc = fakeService([]);
    expect((await startCourseFlow(svc, jobs, "u1", form({ targetDate: "2026-06-14" }), now)).ok).toBe(false);
    expect((await startCourseFlow(svc, jobs, "u1", form({ targetDate: "2031-06-16" }), now)).ok).toBe(false);
    expect(jobs.enqueued).toHaveLength(0);
    expect((await startCourseFlow(svc, jobs, "u1", form({ targetDate: "2026-06-15" }), now)).ok).toBe(true);
    // A different topic, so the second request is not deduped against the first.
    expect((await startCourseFlow(svc, jobs, "u1", form({ targetDate: "2031-06-15", topic: "other castles" }), now)).ok).toBe(true);
    expect(jobs.enqueued.map((j) => j.payload?.["targetDate"])).toEqual(["2026-06-15T00:00:00.000Z", "2031-06-15T00:00:00.000Z"]);
  });
});

describe("finishing a started course (U-001)", () => {
  const done = (userId: string, result: Record<string, unknown> | null, over: Partial<CourseJobRow> = {}): FakeJobs => {
    const jobs = fakeJobs();
    jobs.rows.set("job-9", { userId, kind: JOB_BUILD_COURSE, status: "succeeded", lastError: null, result, ...over });
    return jobs;
  };
  const refusal = { ok: false, code: "topic_not_supported", suggestions: ["Newton's second law", "projectile motion", "forces"] };

  test("the owner's finished job starts the session on the new course's target concept", async () => {
    const calls: Call[] = [];
    const out = await finishCourseFlow(fakeService(calls), done("u1", { ok: true, courseId: "course-7", targetConceptId: "gen-7--target" }), "u1", { jobId: "job-9" });
    expect(out).toEqual({ ok: true, value: "session-1" });
    expect(calls.map((c) => c.method)).toEqual(["startSession"]);
    expect(calls[0]).toMatchObject({ userId: "u1", args: [{ courseId: "course-7", targetConceptId: "gen-7--target" }] });
  });

  test("another student's job, an unknown job or a bad id is refused without starting anything", async () => {
    const calls: Call[] = [];
    const jobs = done("u1", { ok: true, courseId: "course-7", targetConceptId: "gen-7--target" });
    const other = await finishCourseFlow(fakeService(calls), jobs, "u2", { jobId: "job-9" });
    const missing = await finishCourseFlow(fakeService(calls), jobs, "u1", { jobId: "job-404" });
    const bad = await finishCourseFlow(fakeService(calls), jobs, "u1", { jobId: "" });
    for (const out of [other, missing, bad]) expect(out.ok).toBe(false);
    expect(other).toEqual(missing);
    expect(calls).toHaveLength(0);
  });

  test("a job of another kind is not a course job, even the owner's", async () => {
    const calls: Call[] = [];
    const out = await finishCourseFlow(fakeService(calls), done("u1", { ok: true, courseId: "c", targetConceptId: "k" }, { kind: "module.build_map" }), "u1", { jobId: "job-9" });
    expect(out.ok).toBe(false);
    expect(calls).toHaveLength(0);
  });

  test("a job that has not ended yet asks the page to wait, and does not start a session", async () => {
    const calls: Call[] = [];
    const out = await finishCourseFlow(fakeService(calls), done("u1", null, { status: "running" }), "u1", { jobId: "job-9" });
    expect(out).toMatchObject({ ok: false });
    expect(calls).toHaveLength(0);
  });

  test("a refused topic gets our own wording and the stored closest topics, never the planner's text", async () => {
    const out = await finishCourseFlow(fakeService([]), done("u1", { ...refusal, message: "RAW PLANNER REFUSAL: castles are out of scope" }), "u1", { jobId: "job-9" });
    expect(out.ok).toBe(false);
    if (out.ok) throw new Error("unreachable");
    expect(out.failure).toEqual({ kind: "refused", message: friendlyMessage("topic_not_supported"), suggestions: ["Newton's second law", "projectile motion", "forces"] });
    expect(JSON.stringify(out)).not.toContain("RAW PLANNER");
  });

  test("the daily limit carries the time another attempt becomes possible", async () => {
    const out = await finishCourseFlow(fakeService([]), done("u1", { ok: false, code: "generation_limit", resetsAt: "2026-02-03T10:00:00.000Z" }), "u1", { jobId: "job-9" });
    expect(out).toMatchObject({ ok: false, failure: { kind: "limited", resetsAt: "2026-02-03T10:00:00.000Z" } });
  });

  test("a failed build, a job that crashed and any other code map to retryable states with friendly text", async () => {
    const failed = await finishCourseFlow(fakeService([]), done("u1", { ok: false, code: "generation_failed" }), "u1", { jobId: "job-9" });
    expect(failed).toMatchObject({ ok: false, failure: { kind: "failed" } });
    const crashed = await finishCourseFlow(fakeService([]), done("u1", null, { status: "failed", lastError: "handler_threw" }), "u1", { jobId: "job-9" });
    expect(crashed).toMatchObject({ ok: false, failure: { kind: "failed" } });
    const other = await finishCourseFlow(fakeService([]), done("u1", { ok: false, code: "not_found" }), "u1", { jobId: "job-9" });
    expect(other).toMatchObject({ ok: false, failure: { kind: "generic" } });
    const noCredits = await finishCourseFlow(fakeService([]), done("u1", null, { status: "failed", lastError: "credits_limited" }), "u1", { jobId: "job-9" });
    expect(noCredits).toMatchObject({ ok: false, failure: { kind: "limited" } });
    expect(JSON.stringify([failed, crashed, other, noCredits])).not.toContain("handler_threw");
  });

  test("outline_not_kept shows the generation-failed panel with its own sentence, never the planner's text", async () => {
    const out = await finishCourseFlow(fakeService([]), done("u1", { ok: false, code: "outline_not_kept", message: "RAW PLANNER TITLES" }), "u1", { jobId: "job-9" });
    expect(out).toMatchObject({ ok: false, failure: { kind: "failed", message: friendlyMessage("outline_not_kept") } });
    expect(friendlyMessage("outline_not_kept")).toContain("outline");
    expect(JSON.stringify(out)).not.toContain("RAW PLANNER");
  });

  test("a stored result that is not one of ours is a generic failure, not a crash", async () => {
    const out = await finishCourseFlow(fakeService([]), done("u1", { surprise: true }), "u1", { jobId: "job-9" });
    expect(out).toMatchObject({ ok: false, failure: { kind: "generic" } });
  });
});

describe("review and report flows", () => {
  test("starting a review passes only the course id", async () => {
    const calls: Call[] = [];
    expect(await startReviewFlow(fakeService(calls), "u1", { courseId: "c1", userId: "evil" })).toEqual({ ok: true, value: "review-1" });
    expect(calls[0]).toEqual({ method: "startReview", userId: "u1", args: [{ courseId: "c1" }] });
    expect((await startReviewFlow(fakeService(calls), "u1", {})).ok).toBe(false);
    expect(friendlyMessage("review_unavailable")).toContain("Nothing is ready");
  });

  test("a report carries a known reason and a short trimmed note, nothing else", async () => {
    const calls: Call[] = [];
    const svc = fakeService(calls);
    expect(await reportQuestionFlow(svc, "u1", "s1", { questionId: "q1", reason: "wrong_answer", note: "  key says 5  ", userId: "evil" })).toEqual({ ok: true, value: null });
    expect(calls[0]?.args).toEqual(["s1", { questionId: "q1", reason: "wrong_answer", note: "key says 5" }]);
    await reportQuestionFlow(svc, "u1", "s1", { questionId: "q1", reason: "typo", note: "   " });
    expect(calls[1]?.args).toEqual(["s1", { questionId: "q1", reason: "typo" }]);
    expect((await reportQuestionFlow(svc, "u1", "s1", { questionId: "q1", reason: "spam" })).ok).toBe(false);
    expect((await reportQuestionFlow(svc, "u1", "s1", { questionId: "q1", reason: "other", note: "x".repeat(501) })).ok).toBe(false);
    expect(calls).toHaveLength(2);
    expect(friendlyMessage("report_limit")).toContain("reports");
  });

  test("a content report carries a known kind and reason, trimmed text, and only the fields for that kind", async () => {
    const calls: Call[] = [];
    const svc = fakeService(calls);
    const tutor = { kind: "tutor", sessionId: "s1", conceptId: "k1", reason: "incorrect", note: "  wrong  ", excerpt: "  the reply  ", userId: "evil", courseId: "nope" };
    expect(await reportContentFlow(svc, "u1", tutor)).toEqual({ ok: true, value: null });
    expect(calls[0]).toMatchObject({ method: "reportContent", userId: "u1" });
    expect(calls[0]?.args).toEqual([{ kind: "tutor", sessionId: "s1", conceptId: "k1", reason: "incorrect", note: "wrong", excerpt: "the reply" }]);
    await reportContentFlow(svc, "u1", { kind: "notes", courseId: "c1", conceptId: "k1", reason: "other", note: "   ", excerpt: "", sessionId: "ignored" });
    expect(calls[1]?.args).toEqual([{ kind: "notes", courseId: "c1", conceptId: "k1", reason: "other" }]);
    for (const bad of [
      { kind: "question", sessionId: "s1", conceptId: "k1", reason: "other" },
      { kind: "teaching", sessionId: "s1", conceptId: "k1", reason: "wrong_answer" },
      { kind: "teaching", conceptId: "k1", reason: "other" },
      { kind: "notes", sessionId: "s1", conceptId: "k1", reason: "other" },
      { kind: "teaching", sessionId: "s1", conceptId: "k1", reason: "other", note: "x".repeat(501) },
    ]) {
      expect((await reportContentFlow(svc, "u1", bad)).ok).toBe(false);
    }
    expect(calls).toHaveLength(2);
  });
});
