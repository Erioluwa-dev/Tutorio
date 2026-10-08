import { describe, expect, test } from "bun:test";
import { recursionCurriculum } from "@tutorio/content";
import { createSession as newSessionState } from "@tutorio/core";
import {
  attachHintsToAttempt,
  countSessionAgentCalls,
  createCourse,
  createSession,
  getAttemptsByIds,
  getCourse,
  insertAgentRun,
  listCourses,
  listSessions,
  listStudentMisconceptions,
  listUserAttempts,
  recordAttempt,
  recordErrorDiagnosis,
  recordHintEvent,
  resolveConceptMisconceptions,
  seedCurriculum,
  upsertStudentMisconception,
  user,
  type Db,
} from "./index";
import { createTestDb } from "./testing";

async function setup(): Promise<{ db: Db; sessionId: string; courseId: string }> {
  const db = await createTestDb();
  await seedCurriculum(db, recursionCurriculum);
  for (const id of ["alice", "bob"]) await db.insert(user).values({ id, name: id, email: `${id}@example.com` });
  const course = await createCourse(db, "alice", { curriculumId: recursionCurriculum.id });
  const s = await createSession(db, "alice", { courseId: course.id, targetConceptId: "base-case", state: newSessionState("base-case") });
  if (s === null) throw new Error("no session");
  return { db, sessionId: s.id, courseId: course.id };
}

describe("learning repo", () => {
  test("course and session listings are scoped to the user", async () => {
    const { db, courseId, sessionId } = await setup();
    expect((await getCourse(db, "alice", courseId))?.curriculumSlug).toBe(recursionCurriculum.slug);
    expect(await getCourse(db, "bob", courseId)).toBeNull();
    expect((await listCourses(db, "alice")).map((c) => c.course.id)).toEqual([courseId]);
    expect(await listCourses(db, "bob")).toEqual([]);
    expect((await listSessions(db, "alice")).map((s) => s.id)).toEqual([sessionId]);
    expect(await listSessions(db, "bob")).toEqual([]);
  });

  test("attempts, hints and diagnoses", async () => {
    const { db, sessionId } = await setup();
    const a = await recordAttempt(db, "alice", {
      sessionId,
      questionId: "bc-value-1",
      conceptId: "base-case",
      response: "0",
      outcome: "incorrect",
      gradedBy: "deterministic",
    });
    if (a === null) throw new Error("no attempt");
    await recordHintEvent(db, "alice", { sessionId, questionId: "bc-value-1", level: 1, content: "h" });
    expect(await attachHintsToAttempt(db, "alice", { sessionId, questionId: "bc-value-1", attemptId: a.id })).toBe(1);
    expect(await attachHintsToAttempt(db, "alice", { sessionId, questionId: "bc-value-1", attemptId: a.id })).toBe(0);

    expect((await listUserAttempts(db, "alice")).map((x) => x.id)).toEqual([a.id]);
    expect(await listUserAttempts(db, "bob")).toEqual([]);
    expect((await getAttemptsByIds(db, "alice", [a.id]))[0]?.variantGroup).toBe("bc-value");
    expect(await getAttemptsByIds(db, "bob", [a.id])).toEqual([]);

    expect(await recordErrorDiagnosis(db, "bob", { attemptId: a.id, errorType: "unknown", misconceptionTypeId: null, explanation: "x", confidence: 0.5 })).toBeNull();
    const d = await recordErrorDiagnosis(db, "alice", { attemptId: a.id, errorType: "conceptual", misconceptionTypeId: "mis-base-value-zero", explanation: "x", confidence: 1 });
    expect(d?.errorType).toBe("conceptual");
  });

  test("misconceptions: upsert increments, resolve per concept, re-activation", async () => {
    const { db } = await setup();
    const t0 = new Date("2026-01-01T00:00:00Z");
    await upsertStudentMisconception(db, "alice", "mis-base-value-zero", t0);
    const second = await upsertStudentMisconception(db, "alice", "mis-base-value-zero", t0);
    expect(second.evidenceCount).toBe(2);
    await upsertStudentMisconception(db, "alice", "mis-shared-frame", t0);

    expect(await resolveConceptMisconceptions(db, "alice", "base-case", t0)).toBe(1);
    expect(await resolveConceptMisconceptions(db, "bob", "base-case", t0)).toBe(0);
    const list = await listStudentMisconceptions(db, "alice");
    expect(list.find((m) => m.misconceptionTypeId === "mis-base-value-zero")?.status).toBe("resolved");
    expect(list.find((m) => m.misconceptionTypeId === "mis-shared-frame")?.status).toBe("active");

    const again = await upsertStudentMisconception(db, "alice", "mis-base-value-zero", t0);
    expect(again.status).toBe("active");
    expect(again.resolvedAt).toBeNull();
    expect(again.evidenceCount).toBe(3);
  });

  test("agent call count groups runs by trace id", async () => {
    const { db, sessionId } = await setup();
    const run = { sessionId, userId: "alice", role: "r", tier: "fast", provider: "p", model: "m" } as const;
    await insertAgentRun(db, { ...run, traceId: "t1", status: "failed" });
    await insertAgentRun(db, { ...run, traceId: "t1", status: "succeeded" });
    await insertAgentRun(db, { ...run, traceId: "t2", status: "succeeded" });
    expect(await countSessionAgentCalls(db, "alice", sessionId)).toBe(2);
    expect(await countSessionAgentCalls(db, "bob", sessionId)).toBe(0);
  });
});
