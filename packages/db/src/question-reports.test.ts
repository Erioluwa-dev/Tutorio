import { describe, expect, test } from "bun:test";
import { recursionCurriculum } from "@tutorio/content";
import {
  adminOverview,
  course,
  decideQuestionFlag,
  decideQuestionReports,
  learningSession,
  listFlaggedQuestions,
  listReportedQuestions,
  listRetiredQuestionIds,
  retireQuestion,
  oldestCourseGenerationSince,
  retiredQuestion,
  reserveCourseGeneration,
  seedCurriculum,
  submitQuestionReport,
  upsertQuestionFlags,
  user,
  type Db,
} from "./index";
import { createTestDb } from "./testing";

const T0 = new Date("2026-03-01T12:00:00Z");
const DAY = 86_400_000;
const limit = { perDay: 3, since: new Date(T0.getTime() - DAY) };
const [q1, q2, q3, q4] = recursionCurriculum.questions;
if (q1 === undefined || q2 === undefined || q3 === undefined || q4 === undefined) throw new Error("fixture needs four questions");

async function setup(): Promise<Db> {
  const db = await createTestDb();
  await seedCurriculum(db, recursionCurriculum);
  await db.insert(user).values([
    { id: "alice", name: "Alice", email: "alice@example.com" },
    { id: "bob", name: "Bob", email: "bob@example.com" },
  ]);
  for (const u of ["alice", "bob"]) {
    await db.insert(course).values({ id: `course-${u}`, userId: u, curriculumId: recursionCurriculum.id });
    await db
      .insert(learningSession)
      .values({ id: `s-${u}`, userId: u, courseId: `course-${u}`, targetConceptId: "base-case", state: "PRACTICE", sessionData: {} as never });
  }
  return db;
}

describe("question reports", () => {
  test("a report is stored once per student and question; repeats change nothing", async () => {
    const db = await setup();
    const input = { questionId: q1.id, sessionId: "s-alice", reason: "wrong_answer" as const, note: "The key says 5 but I get 6" };
    expect(await submitQuestionReport(db, "alice", input, limit, T0)).toBe("created");
    expect(await submitQuestionReport(db, "alice", { ...input, reason: "typo", note: null }, limit, T0)).toBe("duplicate");
    expect(await submitQuestionReport(db, "bob", { ...input, sessionId: "s-bob", reason: "unclear", note: null }, limit, T0)).toBe("created");

    const [listed] = await listReportedQuestions(db);
    expect(listed).toMatchObject({ questionId: q1.id, reports: 2, reasons: { wrong_answer: 1, unclear: 1 }, notes: ["The key says 5 but I get 6"] });
    expect(listed?.expectedAnswer).toBe(q1.expected_answer ?? null);
  });

  test("a student may report the same question again once the earlier report is decided", async () => {
    const db = await setup();
    const input = { questionId: q1.id, sessionId: "s-alice", reason: "wrong_answer" as const, note: null };
    expect(await submitQuestionReport(db, "alice", input, limit, T0)).toBe("created");
    expect(await submitQuestionReport(db, "alice", input, limit, T0)).toBe("duplicate");
    await decideQuestionReports(db, q1.id, "dismissed", "admin@example.com", T0);
    expect(await submitQuestionReport(db, "alice", input, limit, T0)).toBe("created");
    // The daily limit still counts the earlier, decided report.
    const tight = { perDay: 2, since: limit.since };
    expect(await submitQuestionReport(db, "alice", { ...input, questionId: q2.id }, tight, T0)).toBe("limit");
  });

  test("retiring a question records who and when, closes its reports and flags, and is idempotent", async () => {
    const db = await setup();
    await submitQuestionReport(db, "alice", { questionId: q1.id, sessionId: "s-alice", reason: "wrong_answer", note: null }, limit, T0);
    await upsertQuestionFlags(db, [{ questionId: q1.id, reason: "strong_students_failing", attempts: 10, students: 10, strongAttempts: 10, strongFailRate: 0.8, baselineFailRate: 0, detail: "x" }], T0);
    expect(await listRetiredQuestionIds(db)).toEqual([]);
    expect(await retireQuestion(db, q1.id, "admin@example.com", T0)).toBe("retired");
    expect(await retireQuestion(db, q1.id, "other@example.com", T0)).toBe("already");
    expect(await retireQuestion(db, "no-such-question", "admin@example.com", T0)).toBe("not_found");
    expect(await listRetiredQuestionIds(db)).toEqual([q1.id]);
    const rows = await db.select().from(retiredQuestion);
    expect(rows).toEqual([{ questionId: q1.id, retiredBy: "admin@example.com", retiredAt: T0 }]);
    expect(await listReportedQuestions(db)).toEqual([]);
    expect(await listFlaggedQuestions(db)).toEqual([]);
  });

  test("a student can only report from their own session, and only real questions", async () => {
    const db = await setup();
    const base = { reason: "other" as const, note: null };
    expect(await submitQuestionReport(db, "alice", { ...base, questionId: q1.id, sessionId: "s-bob" }, limit, T0)).toBe("not_found");
    expect(await submitQuestionReport(db, "alice", { ...base, questionId: "no-such-question", sessionId: "s-alice" }, limit, T0)).toBe("not_found");
    expect(await submitQuestionReport(db, "ghost", { ...base, questionId: q1.id, sessionId: "s-alice" }, limit, T0)).toBe("not_found");
    expect(await listReportedQuestions(db)).toEqual([]);
  });

  test("reports are rate limited per student per window, and old ones free the allowance", async () => {
    const db = await setup();
    const file = (q: string, at: Date) =>
      submitQuestionReport(db, "alice", { questionId: q, sessionId: "s-alice", reason: "typo", note: null }, { perDay: 3, since: new Date(at.getTime() - DAY) }, at);
    expect(await file(q1.id, T0)).toBe("created");
    expect(await file(q2.id, T0)).toBe("created");
    expect(await file(q3.id, T0)).toBe("created");
    expect(await file(q4.id, T0)).toBe("limit");
    // Bob's allowance is his own.
    expect(await submitQuestionReport(db, "bob", { questionId: q4.id, sessionId: "s-bob", reason: "typo", note: null }, limit, T0)).toBe("created");
    // A day later the first reports have aged out of the window.
    expect(await file(q4.id, new Date(T0.getTime() + DAY + 1000))).toBe("created");
  });

  test("deciding a question's reports closes them and removes the question from the queue", async () => {
    const db = await setup();
    await submitQuestionReport(db, "alice", { questionId: q1.id, sessionId: "s-alice", reason: "typo", note: null }, limit, T0);
    expect((await adminOverview(db, new Date(0))).reportedQuestions).toBe(1);
    expect(await decideQuestionReports(db, q1.id, "dismissed", "admin@example.com", T0)).toBe(1);
    expect(await decideQuestionReports(db, q1.id, "reviewed", "admin@example.com", T0)).toBe(0);
    expect(await listReportedQuestions(db)).toEqual([]);
    expect((await adminOverview(db, new Date(0))).reportedQuestions).toBe(0);
  });
});

describe("question flags", () => {
  const flag = (questionId: string, strongFailRate = 0.7) => ({
    questionId,
    reason: "strong_students_failing" as const,
    attempts: 10,
    students: 10,
    strongAttempts: 10,
    strongFailRate,
    baselineFailRate: 0,
    detail: `Strong students got it wrong ${String(Math.round(strongFailRate * 100))}% of the time.`,
  });

  test("flags are stored once, refreshed while open, and listed with the question", async () => {
    const db = await setup();
    expect(await upsertQuestionFlags(db, [flag(q1.id)], T0)).toBe(1);
    expect(await upsertQuestionFlags(db, [flag(q1.id, 0.9)], new Date(T0.getTime() + 1000))).toBe(1);
    const listed = await listFlaggedQuestions(db);
    expect(listed).toHaveLength(1);
    expect(listed[0]).toMatchObject({ questionId: q1.id, reason: "strong_students_failing", prompt: q1.prompt });
    expect(listed[0]?.detail).toContain("90%");
    expect((await adminOverview(db, new Date(0))).flaggedQuestions).toBe(1);
  });

  test("a decided flag stays decided when the job runs again", async () => {
    const db = await setup();
    await upsertQuestionFlags(db, [flag(q1.id)], T0);
    expect(await decideQuestionFlag(db, q1.id, "strong_students_failing", "dismissed", "admin@example.com", T0)).toBe(true);
    expect(await decideQuestionFlag(db, q1.id, "strong_students_failing", "reviewed", "admin@example.com", T0)).toBe(false);
    expect(await upsertQuestionFlags(db, [flag(q1.id, 0.95)], T0)).toBe(0);
    expect(await listFlaggedQuestions(db)).toEqual([]);
  });
});

describe("course generation window", () => {
  test("reports when the oldest attempt in the window ages out", async () => {
    const db = await setup();
    const since = new Date(T0.getTime() - DAY);
    expect(await oldestCourseGenerationSince(db, "alice", since)).toBeNull();
    const first = new Date(T0.getTime() - 3 * 3_600_000);
    expect(await reserveCourseGeneration(db, "alice", since, 5, first)).toBe(true);
    expect(await reserveCourseGeneration(db, "alice", since, 5, T0)).toBe(true);
    expect((await oldestCourseGenerationSince(db, "alice", since))?.getTime()).toBe(first.getTime());
    expect(await oldestCourseGenerationSince(db, "bob", since)).toBeNull();
  });
});
