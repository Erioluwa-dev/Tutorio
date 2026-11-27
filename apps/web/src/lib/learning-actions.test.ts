import { describe, expect, test } from "bun:test";
import type { LearningError, LearningService } from "@tutorio/learning";
import {
  askTutorFlow,
  formToObject,
  friendlyMessage,
  regenerateNotesFlow,
  reportContentFlow,
  reportQuestionFlow,
  requestNotesFlow,
  sessionStepFlow,
  startCourseFlow,
  startReviewFlow,
  submitAnswerFlow,
  withUser,
} from "./learning-actions";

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

  test("a topic with a hand-written course uses it, whatever the casing, and parses the date", async () => {
    const calls: Call[] = [];
    const out = await startCourseFlow(fakeService(calls), "u1", formToObject(startForm("  Recursion ")));
    expect(out).toEqual({ ok: true, value: "session-1" });
    expect(calls.map((c) => c.method)).toEqual(["startCourse", "startSession"]);
    expect(calls[0]?.args[0]).toEqual({
      curriculumSlug: "recursion",
      selfReportedConfidence: "low",
      level: "beginner",
      targetDate: new Date("2026-12-01T00:00:00.000Z"),
    });
  });

  test("any other topic gets a generated course and starts on its target concept", async () => {
    const calls: Call[] = [];
    const out = await startCourseFlow(fakeService(calls), "u1", formToObject(startForm("Python for loops")));
    expect(out).toEqual({ ok: true, value: "session-1" });
    expect(calls.map((c) => c.method)).toEqual(["startTopicCourse", "startSession"]);
    expect(calls[0]?.args[0]).toMatchObject({ topic: "Python for loops", goal: "exam", level: "beginner" });
    expect(calls[1]?.args[0]).toEqual({ courseId: "course-2", targetConceptId: "gen-x--target" });
  });

  test("generation errors get friendly messages", () => {
    expect(friendlyMessage("topic_not_supported")).toContain("physics and chemistry");
    expect(friendlyMessage("generation_limit")).toContain("attempts in the last 24 hours");
    expect(friendlyMessage("generation_failed")).toContain("couldn't build");
  });

  test("invalid input is rejected before the service is called", async () => {
    const calls: Call[] = [];
    const out = await startCourseFlow(fakeService(calls), "u1", { topic: "chess", goal: "fun", level: "beginner", selfReportedConfidence: "low" });
    expect(out.ok).toBe(false);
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

describe("start-course failure states (U-001)", () => {
  const form = (extra: Record<string, string> = {}) => ({
    topic: "medieval castles",
    goal: "class",
    level: "beginner",
    selfReportedConfidence: "low",
    ...extra,
  });
  const failing = (error: LearningError): LearningService => ({
    ...fakeService([]),
    startTopicCourse: () => Promise.resolve({ ok: false, error }),
  });

  test("a refused topic gets our own wording and the closest supported topics, never the planner's text", async () => {
    const out = await startCourseFlow(
      failing({ code: "topic_not_supported", message: "RAW PLANNER REFUSAL: castles are out of scope", details: { domain: "other" } }),
      "u1",
      form({ domainHint: "physics" }),
    );
    expect(out.ok).toBe(false);
    if (out.ok) throw new Error("unreachable");
    expect(out.failure?.kind).toBe("refused");
    expect(out.failure?.suggestions).toHaveLength(3);
    expect(out.failure?.suggestions?.[0]).toBe("Newton's second law");
    expect(JSON.stringify(out)).not.toContain("RAW PLANNER");
  });

  test("the daily limit carries the time another attempt becomes possible", async () => {
    const out = await startCourseFlow(failing({ code: "generation_limit", message: "internal", details: { resetsAt: "2026-02-03T10:00:00.000Z" } }), "u1", form());
    expect(out).toMatchObject({ ok: false, failure: { kind: "limited", resetsAt: "2026-02-03T10:00:00.000Z" } });
  });

  test("a failed build and any other error map to retryable states with friendly text", async () => {
    const failed = await startCourseFlow(failing({ code: "generation_failed", message: "stack trace at gen.ts" }), "u1", form());
    expect(failed).toMatchObject({ ok: false, failure: { kind: "failed" } });
    const other = await startCourseFlow(failing({ code: "not_found", message: "stack trace at gen.ts" }), "u1", form());
    expect(other).toMatchObject({ ok: false, failure: { kind: "generic" } });
    expect(JSON.stringify([failed, other])).not.toContain("stack trace");
  });

  test("the domain hint must be one we know, and is never sent to the service", async () => {
    const calls: Call[] = [];
    expect((await startCourseFlow(fakeService(calls), "u1", form({ domainHint: "history" }))).ok).toBe(false);
    expect(calls).toHaveLength(0);
    expect((await startCourseFlow(fakeService(calls), "u1", form({ domainHint: "math" }))).ok).toBe(true);
    expect(JSON.stringify(calls[0]?.args)).not.toContain("domainHint");
  });

  test("a target date must be today or later, and within five years", async () => {
    const now = () => new Date("2026-06-15T12:00:00Z");
    const calls: Call[] = [];
    const svc = fakeService(calls);
    expect((await startCourseFlow(svc, "u1", form({ targetDate: "2026-06-14" }), now)).ok).toBe(false);
    expect((await startCourseFlow(svc, "u1", form({ targetDate: "2031-06-16" }), now)).ok).toBe(false);
    expect(calls).toHaveLength(0);
    expect((await startCourseFlow(svc, "u1", form({ targetDate: "2026-06-15" }), now)).ok).toBe(true);
    expect((await startCourseFlow(svc, "u1", form({ targetDate: "2031-06-15" }), now)).ok).toBe(true);
    expect(calls.filter((c) => c.method === "startTopicCourse")).toHaveLength(2);
    expect(calls[0]?.args[0]).toMatchObject({ targetDate: new Date("2026-06-15T00:00:00.000Z") });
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
