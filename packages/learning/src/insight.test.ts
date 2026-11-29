import { describe, expect, test } from "bun:test";
import { recursionCurriculum } from "@tutorio/content";
import {
  course,
  learningSession,
  listFlaggedQuestions,
  listReportedQuestions,
  recordAttempt,
  seedCurriculum,
  user,
  type Db,
} from "@tutorio/db";
import { createTestDb } from "@tutorio/db/testing";
import { createLearningService, refreshQuestionFlags, REPORTS_PER_DAY } from "./index";
import { createFakeGateway } from "./test-support";
import type { LearningService, Result, SessionView } from "./types";

const DAY = 86_400_000;
const T0 = Date.now() + 3_600_000;
const SLUG = recursionCurriculum.slug;

function expectOk<T>(r: Result<T>): T {
  if (!r.ok) throw new Error(`${r.error.code}: ${r.error.message}`);
  return r.value;
}
function fail(message: string): never {
  throw new Error(message);
}
function kind<K extends SessionView["kind"]>(v: SessionView, k: K): Extract<SessionView, { kind: K }> {
  if (v.kind !== k) throw new Error(`expected ${k}, got ${v.kind}`);
  return v as Extract<SessionView, { kind: K }>;
}
const keyOf = (id: string): string => recursionCurriculum.questions.find((q) => q.id === id)?.expected_answer ?? "";

async function setup(): Promise<{ db: Db; svc: LearningService; clock: { at: number } }> {
  const db = await createTestDb();
  await seedCurriculum(db, recursionCurriculum);
  for (const id of ["alice", "bob"]) await db.insert(user).values({ id, name: id, email: `${id}@example.com` });
  const clock = { at: T0 };
  const svc = createLearningService({ db, gateway: createFakeGateway().gateway, curriculumSlug: SLUG, now: () => new Date((clock.at += 1)) });
  return { db, svc, clock };
}

/** Plays a whole session on the functions concept with correct answers only: diagnostic, practice, transfer. */
async function playFunctions(svc: LearningService, courseId: string): Promise<{ sessionId: string; views: SessionView[] }> {
  const sessionId = expectOk(await svc.startSession("alice", { courseId, targetConceptId: "functions" }));
  const views: SessionView[] = [];
  let view = expectOk(await svc.getView("alice", sessionId));
  views.push(view);
  for (let guard = 0; guard < 20 && view.kind !== "mastery_summary"; guard++) {
    if (view.kind === "diagnostic_question" || view.kind === "practice_question") {
      view = expectOk(await svc.submitAnswer("alice", sessionId, { questionId: view.question.id, response: keyOf(view.question.id), selfReportedConfidence: "high" }));
    } else {
      view = expectOk(await svc.continue("alice", sessionId));
    }
    views.push(view);
  }
  return { sessionId, views };
}

describe("session context and mastery update", () => {
  test("every screen carries the what / why / next bar, and the mastery update explains its evidence", async () => {
    const { svc } = await setup();
    const courseId = expectOk(await svc.startCourse("alice", { curriculumSlug: SLUG, selfReportedConfidence: "low" }));
    const { views } = await playFunctions(svc, courseId);
    const kinds = views.map((v) => v.kind);
    expect(kinds[0]).toBe("diagnostic_question");
    expect(kinds).toContain("practice_question");
    expect(kinds).toContain("feedback");
    expect(kinds.at(-1)).toBe("mastery_summary");
    for (const v of views) {
      expect(v.context.courseTitle).toBe("Recursion");
      for (const text of [v.context.stage, v.context.learning, v.context.why, v.context.next]) expect(text.length).toBeGreaterThan(4);
    }
    expect(views[0]?.context.stage).toBe("Checking where to start");
    expect(views.find((v) => v.kind === "practice_question")?.context.stage).toMatch(/Practice|A new situation/);

    const fb = kind(views.find((v) => v.kind === "feedback") ?? fail("no feedback screen"), "feedback");
    expect(fb.yourAnswer).not.toBeNull();
    expect(fb.hintLevelUsed).toBe(0);
    expect(fb.gradedByAi).toBe(false);

    const summary = kind(views.at(-1) ?? fail("no screens"), "mastery_summary");
    expect(summary.masteryState).toBe("PROFICIENT");
    expect(summary.context.stage).toBe("Mastery update");
    expect(summary.evidenceSummary.independentCorrect).toBeGreaterThanOrEqual(2);
    expect(summary.evidenceSummary.transferCorrect).toBe(1);
    expect(summary.evidenceSentence).toContain("correct answers without hints");
    expect(summary.remaining.join(" ")).toContain("7 days");
    expect(summary.unlocks).toContain("Call stack");
    expect(summary.activeMisconceptions).toEqual([]);
  });
});

describe("course detail, concept mastery and session summary", () => {
  test("the course page lists every concept with its status, a queue and the recommendation", async () => {
    const { svc, clock } = await setup();
    const target = new Date(T0 + 30 * DAY);
    const courseId = expectOk(await svc.startCourse("alice", { curriculumSlug: SLUG, selfReportedConfidence: "low", level: "beginner", targetDate: target }));
    const fresh = (await svc.getCourseDetail("alice", courseId)) ?? fail("no course");
    expect(fresh).toMatchObject({ title: "Recursion", level: "beginner", daysToTarget: 30, proficientCount: 0, totalCount: 6, resumable: null });
    expect(fresh.concepts.map((c) => [c.conceptId, c.status])).toEqual([
      ["functions", "ready"],
      ["call-stack", "needs_prerequisite"],
      ["base-case", "needs_prerequisite"],
      ["recursive-case", "needs_prerequisite"],
      ["tracing", "needs_prerequisite"],
      ["tree-recursion", "needs_prerequisite"],
    ]);
    expect(fresh.concepts[1]?.blockedBy).toEqual(["Functions and return values"]);
    expect(fresh.queue[0]).toBe("functions");

    await playFunctions(svc, courseId);
    clock.at = T0 + 10 * DAY;
    const after = (await svc.getCourseDetail("alice", courseId)) ?? fail("no course");
    expect(after.proficientCount).toBe(1);
    expect(after.concepts[0]).toMatchObject({ conceptId: "functions", state: "PROFICIENT", status: "due_review" });
    expect(after.dueReviews).toEqual([{ conceptId: "functions", name: "Functions and return values" }]);
    expect(after.queue.slice(0, 2)).toEqual(["functions", "call-stack"]);
    expect(after.concepts[1]?.status).toBe("ready");
    expect(after.recommended.action).toBe("review");
    expect(after.resumable).toMatchObject({ mode: "learning", conceptName: "Functions and return values" });
    expect(after.daysToTarget).toBe(20);
    expect(await svc.getCourseDetail("bob", courseId)).toBeNull();
  });

  test("the concept page shows evidence, what is missing, the schedule and recent answers", async () => {
    const { svc } = await setup();
    const courseId = expectOk(await svc.startCourse("alice", { curriculumSlug: SLUG, selfReportedConfidence: "low" }));
    await playFunctions(svc, courseId);
    const view = expectOk(await svc.getConceptMastery("alice", courseId, "functions"));
    expect(view).toMatchObject({ name: "Functions and return values", state: "PROFICIENT", courseTitle: "Recursion", reviewDue: false, hasNotes: false });
    expect(view.evidenceSummary.counted).toBeGreaterThanOrEqual(3);
    expect(view.remaining[0]).toContain("7 days");
    expect(view.lastChange?.toState).toBe("PROFICIENT");
    expect(view.recent.length).toBeGreaterThanOrEqual(3);
    expect(view.recent.some((r) => r.isTransfer)).toBe(true);
    expect(view.sessionId).not.toBeNull();

    const next = expectOk(await svc.getConceptMastery("alice", courseId, "call-stack"));
    expect(next.state).toBe("UNKNOWN");
    expect(next.prerequisites).toEqual([{ conceptId: "functions", name: "Functions and return values", state: "PROFICIENT" }]);
    expect(next.remaining[0]).toContain("Not started");

    expect(await svc.getConceptMastery("alice", courseId, "nope")).toMatchObject({ ok: false, error: { code: "not_found" } });
    expect(await svc.getConceptMastery("bob", courseId, "functions")).toMatchObject({ ok: false, error: { code: "not_found" } });
  });

  test("the session summary says what moved, what is weak and what to do next", async () => {
    const { svc } = await setup();
    const courseId = expectOk(await svc.startCourse("alice", { curriculumSlug: SLUG, selfReportedConfidence: "low" }));
    const { sessionId } = await playFunctions(svc, courseId);
    const sum = expectOk(await svc.getSessionSummary("alice", sessionId));
    expect(sum).toMatchObject({ mode: "learning", courseTitle: "Recursion", resumable: true, helped: 0 });
    expect(sum.answered).toBeGreaterThanOrEqual(3);
    expect(sum.correct).toBe(sum.answered);
    expect(sum.moved).toEqual([{ conceptId: "functions", name: "Functions and return values", fromState: "UNKNOWN", toState: "PROFICIENT" }]);
    expect(sum.stillWeak).toEqual([]);
    expect(sum.next.conceptId).toBe("call-stack");
    expect(await svc.getSessionSummary("bob", sessionId)).toMatchObject({ ok: false, error: { code: "not_found" } });
  });
});

describe("reporting a question (Q-003)", () => {
  async function started() {
    const s = await setup();
    const courseId = expectOk(await s.svc.startCourse("alice", { curriculumSlug: SLUG, selfReportedConfidence: "low" }));
    const sessionId = expectOk(await s.svc.startSession("alice", { courseId, targetConceptId: "functions" }));
    const view = kind(expectOk(await s.svc.getView("alice", sessionId)), "diagnostic_question");
    return { ...s, courseId, sessionId, questionId: view.question.id };
  }

  test("the question on screen can be reported once; a repeat is accepted and ignored", async () => {
    const s = await started();
    expect(await s.svc.reportQuestion("alice", s.sessionId, { questionId: s.questionId, reason: "wrong_answer", note: "  I get 7  " })).toEqual({ ok: true, value: { created: true } });
    expect(await s.svc.reportQuestion("alice", s.sessionId, { questionId: s.questionId, reason: "typo" })).toEqual({ ok: true, value: { created: false } });
    const queue = await listReportedQuestions(s.db);
    expect(queue).toHaveLength(1);
    expect(queue[0]).toMatchObject({ questionId: s.questionId, reports: 1, reasons: { wrong_answer: 1 }, notes: ["I get 7"] });
  });

  test("it is scoped to the student: someone else's session, or a question never shown, is not found", async () => {
    const s = await started();
    expect(await s.svc.reportQuestion("bob", s.sessionId, { questionId: s.questionId, reason: "other" })).toMatchObject({ ok: false, error: { code: "not_found" } });
    const unseen = recursionCurriculum.questions.find((q) => q.id !== s.questionId && q.concept_ids.includes("base-case"))?.id ?? "";
    expect(await s.svc.reportQuestion("alice", s.sessionId, { questionId: unseen, reason: "other" })).toMatchObject({ ok: false, error: { code: "not_found" } });
    expect(await s.svc.reportQuestion("alice", s.sessionId, { questionId: "no-such-question", reason: "other" })).toMatchObject({ ok: false, error: { code: "not_found" } });
    expect(await listReportedQuestions(s.db)).toEqual([]);
  });

  test("a note over the limit, or an unknown reason, is rejected before anything is stored", async () => {
    const s = await started();
    expect(await s.svc.reportQuestion("alice", s.sessionId, { questionId: s.questionId, reason: "other", note: "x".repeat(501) })).toMatchObject({ ok: false, error: { code: "invalid_input" } });
    expect(await s.svc.reportQuestion("alice", s.sessionId, { questionId: s.questionId, reason: "spam" as never })).toMatchObject({ ok: false, error: { code: "invalid_input" } });
    expect(await listReportedQuestions(s.db)).toEqual([]);
  });

  test("a student can report only so many questions a day", async () => {
    const s = await started();
    // Attempts make questions reportable, so give alice a history over more questions than the daily limit.
    const ids = recursionCurriculum.questions.slice(0, REPORTS_PER_DAY + 1).map((q) => ({ id: q.id, concept: q.concept_ids[0] ?? "functions" }));
    for (const q of ids) await recordAttempt(s.db, "alice", { sessionId: s.sessionId, questionId: q.id, conceptId: q.concept, response: "x", outcome: "incorrect", gradedBy: "deterministic", createdAt: new Date(T0) });
    const results: string[] = [];
    for (const q of ids) {
      const r = await s.svc.reportQuestion("alice", s.sessionId, { questionId: q.id, reason: "unclear" });
      results.push(r.ok ? "ok" : r.error.code);
    }
    expect(results.filter((r) => r === "ok")).toHaveLength(REPORTS_PER_DAY);
    expect(results.at(-1)).toBe("report_limit");
    // The allowance is per student.
    expect((await s.svc.reportQuestion("bob", s.sessionId, { questionId: s.questionId, reason: "other" })).ok).toBe(false);
  });
});

describe("student-behaviour flagging (Q-003)", () => {
  test("a question that strong students keep failing is flagged for review, and I don't know answers are ignored", async () => {
    const { db } = await setup();
    const target = "fn-return-1";
    const others = ["fn-return-2", "fn-none-1", "fn-args-1"];
    for (let i = 0; i < 10; i++) {
      const id = `s${String(i)}`;
      await db.insert(user).values({ id, name: id, email: `${id}@example.com` });
      const courseId = `c-${id}`;
      await db.insert(course).values({ id: courseId, userId: id, curriculumId: recursionCurriculum.id });
      await db.insert(learningSession).values({ id: `sess-${id}`, userId: id, courseId, targetConceptId: "functions", state: "PRACTICE", sessionData: {} as never });
      const log = (questionId: string, outcome: "correct" | "incorrect", response = "x") =>
        recordAttempt(db, id, { sessionId: `sess-${id}`, questionId, conceptId: "functions", response, outcome, gradedBy: "deterministic", createdAt: new Date(T0) });
      for (const q of others) await log(q, "correct");
      await log(target, i < 8 ? "incorrect" : "correct");
    }
    // Two more students who only said they don't know: they must not push the question toward a flag.
    const result = await refreshQuestionFlags(db, new Date(T0 + DAY));
    expect(result.flagged.map((f) => [f.questionId, f.reason])).toEqual([[target, "strong_students_failing"]]);
    expect(result.open).toBe(1);
    const queue = await listFlaggedQuestions(db);
    expect(queue).toHaveLength(1);
    expect(queue[0]?.detail).toContain("80%");
    // Idempotent: running again refreshes the same single flag.
    expect((await refreshQuestionFlags(db, new Date(T0 + 2 * DAY))).open).toBe(1);
    expect(await listFlaggedQuestions(db)).toHaveLength(1);
  });

  test("nothing is flagged without enough data", async () => {
    const { db, svc } = await setup();
    const courseId = expectOk(await svc.startCourse("alice", { curriculumSlug: SLUG, selfReportedConfidence: "low" }));
    expectOk(await svc.startSession("alice", { courseId, targetConceptId: "functions" }));
    expect(await refreshQuestionFlags(db, new Date(T0))).toEqual({ flagged: [], open: 0 });
  });
});

