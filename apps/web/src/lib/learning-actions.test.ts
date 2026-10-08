import { describe, expect, test } from "bun:test";
import type { LearningService } from "@tutorio/learning";
import {
  formToObject,
  friendlyMessage,
  sessionStepFlow,
  startCourseFlow,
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
  const startSession = record("startSession");
  const submitAnswer = record("submitAnswer");
  const step = record("step");
  return {
    startCourse: (u, i) => (startCourse(u, i), reply("course-1")),
    startSession: (u, i) => (startSession(u, i), reply("session-1")),
    submitAnswer: (u, s, i) => (submitAnswer(u, s, i), reply(null as never)),
    continue: (u, s) => (step(u, s), reply(null as never)),
    pause: (u, s) => (step(u, s), reply(null as never)),
    resume: (u, s) => (step(u, s), reply(null as never)),
    requestHint: () => reply({ level: 1, text: "t", fallback: false }),
    getView: () => reply(null as never),
    getDashboard: () => Promise.reject(new Error("unused")),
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

  test("start course creates a session and parses the date", async () => {
    const calls: Call[] = [];
    const form = new FormData();
    form.set("topic", "recursion");
    form.set("selfReportedConfidence", "low");
    form.set("level", "");
    form.set("targetDate", "2026-12-01");
    const out = await startCourseFlow(fakeService(calls), "u1", formToObject(form));
    expect(out).toEqual({ ok: true, value: "session-1" });
    expect(calls.map((c) => c.method)).toEqual(["startCourse", "startSession"]);
  });

  test("invalid input is rejected before the service is called", async () => {
    const calls: Call[] = [];
    const out = await startCourseFlow(fakeService(calls), "u1", { topic: "chess", selfReportedConfidence: "low" });
    expect(out.ok).toBe(false);
    const missing = await submitAnswerFlow(fakeService(calls), "u1", "s1", { questionId: "q", response: "x" });
    expect(missing.ok).toBe(false);
    expect(calls).toHaveLength(0);
  });

  test("service errors become friendly messages without internals", async () => {
    const out = await sessionStepFlow(fakeService([], "conflict"), "u1", "continue", "s1");
    expect(out).toEqual({ ok: false, message: friendlyMessage("conflict"), refresh: true });
    expect(JSON.stringify(out)).not.toContain("INTERNAL");
  });
});
