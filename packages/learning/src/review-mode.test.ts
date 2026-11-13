import { describe, expect, test } from "bun:test";
import { recursionCurriculum } from "@tutorio/content";
import { REVIEW_HINT_CAP } from "@tutorio/core";
import { getMasteryRecord, learningSession, listUserAttempts, recordAttempt, seedCurriculum, user, type Db } from "@tutorio/db";
import { createTestDb } from "@tutorio/db/testing";
import { createLearningService } from "./index";
import { applyFor } from "./progress";
import type { Env } from "./env";
import { createFakeGateway } from "./test-support";
import type { LearningService, Result, SessionView } from "./types";

const DAY = 86_400_000;
const T0 = Date.parse("2026-01-01T00:00:00Z");
const SLUG = recursionCurriculum.slug;

function expectOk<T>(r: Result<T>): T {
  if (!r.ok) throw new Error(`${r.error.code}: ${r.error.message}`);
  return r.value;
}
function kind<K extends SessionView["kind"]>(v: SessionView, k: K): Extract<SessionView, { kind: K }> {
  if (v.kind !== k) throw new Error(`expected ${k}, got ${v.kind}`);
  return v as Extract<SessionView, { kind: K }>;
}
const keyOf = (id: string): string => {
  const q = recursionCurriculum.questions.find((x) => x.id === id);
  if (q?.expected_answer === undefined) throw new Error(`no key for ${id}`);
  return q.expected_answer;
};

interface Setup {
  db: Db;
  svc: LearningService;
  courseId: string;
  clock: { at: number };
  /** Makes a concept PROFICIENT at T0 with two independent answers, one of them a transfer item. */
  proficient: (conceptId: string, ...questionIds: string[]) => Promise<void>;
}

async function setup(): Promise<Setup> {
  const db = await createTestDb();
  await seedCurriculum(db, recursionCurriculum);
  for (const id of ["alice", "bob"]) await db.insert(user).values({ id, name: id, email: `${id}@example.com` });
  const clock = { at: T0 };
  const fake = createFakeGateway();
  const svc = createLearningService({ db, gateway: fake.gateway, curriculumSlug: SLUG, now: () => new Date(clock.at) });
  const courseId = expectOk(await svc.startCourse("alice", { curriculumSlug: SLUG, selfReportedConfidence: "medium" }));
  await db
    .insert(learningSession)
    .values({ id: "history", userId: "alice", courseId, targetConceptId: "base-case", state: "COMPLETED", sessionData: {} as never });
  return {
    db,
    svc,
    courseId,
    clock,
    proficient: async (conceptId, ...questionIds) => {
      for (const [i, questionId] of questionIds.entries()) {
        await recordAttempt(db, "alice", { sessionId: "history", questionId, conceptId, response: "x", outcome: "correct", gradedBy: "deterministic", createdAt: new Date(T0 + i * 60_000) });
      }
      expect((await applyFor({ now: () => new Date(T0 + 60_000) } as Env, db, "alice", conceptId, true)).state).toBe("PROFICIENT");
    },
  };
}

describe("review mode (G-013)", () => {
  test("a due concept is offered on the dashboard and served in its own session, with a hint cap", async () => {
    const s = await setup();
    await s.proficient("base-case", "bc-identify-1", "bc-transfer-1");
    s.clock.at = T0 + 3 * DAY;
    expect((await s.svc.getDashboard("alice")).dueReviews).toEqual([]);
    expect(await s.svc.startReview("alice", { courseId: s.courseId })).toMatchObject({ ok: false, error: { code: "review_unavailable" } });

    s.clock.at = T0 + 8 * DAY;
    const due = (await s.svc.getDashboard("alice")).dueReviews;
    expect(due).toHaveLength(1);
    expect(due[0]).toMatchObject({ conceptId: "base-case", courseTitle: "Recursion", masteryState: "PROFICIENT" });
    expect(Date.parse(due[0]?.dueAt ?? "")).toBe(T0 + 60_000 + 7 * DAY);

    const sessionId = expectOk(await s.svc.startReview("alice", { courseId: s.courseId }));
    // Starting again resumes the same open review instead of stacking another.
    expect(expectOk(await s.svc.startReview("alice", { courseId: s.courseId }))).toBe(sessionId);

    const view = kind(expectOk(await s.svc.getView("alice", sessionId)), "practice_question");
    expect(view.phase).toBe("review");
    expect(view.progress.review).toEqual({ current: 1, total: 1 });
    expect(view.context).toMatchObject({ mode: "review", stage: "Review 1 of 1", learning: "Remembering Base case" });
    expect(view.question.maxHintLevel).toBe(REVIEW_HINT_CAP);

    // Fresh variant group, never a transfer item.
    const served = recursionCurriculum.questions.find((q) => q.id === view.question.id);
    expect(served?.is_transfer).toBe(false);
    expect(["bc-identify", "bc-transfer"]).not.toContain(served?.variant_group);

    // The nudge is allowed; anything bigger is refused, so the answer can still count as independent.
    expect((await s.svc.requestHint("alice", sessionId, { questionId: view.question.id })).ok).toBe(true);
    expect(await s.svc.requestHint("alice", sessionId, { questionId: view.question.id })).toMatchObject({ ok: false, error: { code: "hint_limit" } });
    expect(kind(expectOk(await s.svc.getView("alice", sessionId)), "practice_question").allowedActions).not.toContain("request_hint");
  });

  test("an independent correct review answer is recorded as evidence and earns MASTERED through the G-012 rules", async () => {
    const s = await setup();
    await s.proficient("base-case", "bc-identify-1", "bc-transfer-1");
    s.clock.at = T0 + 8 * DAY;
    const sessionId = expectOk(await s.svc.startReview("alice", { courseId: s.courseId }));
    const q = kind(expectOk(await s.svc.getView("alice", sessionId)), "practice_question").question;

    const fb = kind(expectOk(await s.svc.submitAnswer("alice", sessionId, { questionId: q.id, response: keyOf(q.id), selfReportedConfidence: "high" })), "feedback");
    expect(fb.outcome).toBe("correct");
    expect(fb.nextStep).toBe("review_summary");
    expect(fb.hintLevelUsed).toBe(0);

    const record = await getMasteryRecord(s.db, "alice", "base-case");
    expect(record?.state).toBe("MASTERED");
    const attempts = await listUserAttempts(s.db, "alice");
    const stored = attempts.find((a) => a.questionId === q.id);
    expect(stored).toMatchObject({ sessionId, outcome: "correct", maxHintLevel: 0, isTransfer: false });
    // The next check widens to 21 days after the passed review (G-012). Attempts are stamped by the database clock.
    expect(record?.nextReviewAt?.getTime()).toBe((stored?.createdAt.getTime() ?? 0) + 21 * DAY);

    const summary = kind(expectOk(await s.svc.continue("alice", sessionId)), "review_summary");
    expect(summary.finished).toBe(false);
    expect(summary.results).toHaveLength(1);
    expect(summary.results[0]).toMatchObject({ conceptId: "base-case", stateBefore: "PROFICIENT", stateAfter: "MASTERED" });
    expect(summary.results[0]?.result.verdict).toBe("mastered");

    const done = kind(expectOk(await s.svc.continue("alice", sessionId)), "review_summary");
    expect(done.finished).toBe(true);
    expect(done.allowedActions).toEqual([]);
    expect((await s.svc.getDashboard("alice")).dueReviews).toEqual([]);
    expect((await s.svc.getDashboard("alice")).resumableSessions).toEqual([]);
  });

  test("a hint of level 1 still counts as independent; a miss is evidence but does not lower the state", async () => {
    const s = await setup();
    await s.proficient("base-case", "bc-identify-1", "bc-transfer-1");
    s.clock.at = T0 + 8 * DAY;
    const sessionId = expectOk(await s.svc.startReview("alice", { courseId: s.courseId }));
    const q = kind(expectOk(await s.svc.getView("alice", sessionId)), "practice_question").question;
    expect((await s.svc.requestHint("alice", sessionId, { questionId: q.id })).ok).toBe(true);
    const fb = kind(expectOk(await s.svc.submitAnswer("alice", sessionId, { questionId: q.id, response: keyOf(q.id), selfReportedConfidence: "low" })), "feedback");
    expect(fb.hintLevelUsed).toBe(1);
    expect((await getMasteryRecord(s.db, "alice", "base-case"))?.state).toBe("MASTERED");
  });

  test("a wrong review answer is saved as evidence, leaves the concept PROFICIENT and due, and never opens reteach or transfer", async () => {
    const s = await setup();
    await s.proficient("base-case", "bc-identify-1", "bc-transfer-1");
    s.clock.at = T0 + 8 * DAY;
    const sessionId = expectOk(await s.svc.startReview("alice", { courseId: s.courseId }));
    const q = kind(expectOk(await s.svc.getView("alice", sessionId)), "practice_question").question;

    const fb = kind(expectOk(await s.svc.submitAnswer("alice", sessionId, { questionId: q.id, response: "definitely wrong", selfReportedConfidence: "high" })), "feedback");
    expect(fb.outcome).toBe("incorrect");
    expect(fb.nextStep).toBe("review_summary");
    expect((await getMasteryRecord(s.db, "alice", "base-case"))?.state).toBe("PROFICIENT");

    const summary = kind(expectOk(await s.svc.continue("alice", sessionId)), "review_summary");
    expect(summary.results[0]?.result.verdict).toBe("missed");
    expect(summary.results[0]?.result.detail).toContain("One miss does not lower your level");
    expect((await listUserAttempts(s.db, "alice")).some((a) => a.questionId === q.id && a.outcome === "incorrect")).toBe(true);
    // A missed review is a lapse: not asked again in the same sitting, back the next day while fresh questions remain (R-006).
    expect((await s.svc.getDashboard("alice")).dueReviews).toEqual([]);
    // Attempts carry the database's own timestamp, so step the fake clock from the miss itself.
    const miss = (await listUserAttempts(s.db, "alice")).find((a) => a.questionId === q.id);
    s.clock.at = (miss?.createdAt.getTime() ?? T0) + 1.1 * DAY;
    expect((await s.svc.getDashboard("alice")).dueReviews.map((d) => d.conceptId)).toEqual(["base-case"]);
  });

  test("two due concepts are reviewed in curriculum order, one question each", async () => {
    const s = await setup();
    await s.proficient("base-case", "bc-identify-1", "bc-transfer-1");
    await s.proficient("functions", "fn-return-1", "fn-transfer-1");
    s.clock.at = T0 + 8 * DAY;
    const sessionId = expectOk(await s.svc.startReview("alice", { courseId: s.courseId }));

    let view = kind(expectOk(await s.svc.getView("alice", sessionId)), "practice_question");
    expect(view.conceptId).toBe("functions");
    expect(view.progress.review).toEqual({ current: 1, total: 2 });
    const first = kind(expectOk(await s.svc.submitAnswer("alice", sessionId, { questionId: view.question.id, response: keyOf(view.question.id), selfReportedConfidence: "high" })), "feedback");
    expect(first.nextStep).toBe("review_next");

    view = kind(expectOk(await s.svc.continue("alice", sessionId)), "practice_question");
    expect(view.conceptId).toBe("base-case");
    expect(view.progress.review).toEqual({ current: 2, total: 2 });
    expect(view.phase).toBe("review");
    const last = kind(expectOk(await s.svc.submitAnswer("alice", sessionId, { questionId: view.question.id, response: "nope", selfReportedConfidence: "low" })), "feedback");
    expect(last.nextStep).toBe("review_summary");

    const summary = kind(expectOk(await s.svc.continue("alice", sessionId)), "review_summary");
    expect(summary.results.map((r) => [r.conceptId, r.result.verdict])).toEqual([
      ["functions", "mastered"],
      ["base-case", "missed"],
    ]);
  });

  test("a review can be paused and resumed in place, and belongs to its student alone", async () => {
    const s = await setup();
    await s.proficient("base-case", "bc-identify-1", "bc-transfer-1");
    s.clock.at = T0 + 8 * DAY;
    const sessionId = expectOk(await s.svc.startReview("alice", { courseId: s.courseId }));
    const before = kind(expectOk(await s.svc.getView("alice", sessionId)), "practice_question");
    expect(kind(expectOk(await s.svc.pause("alice", sessionId)), "paused").context.mode).toBe("review");
    const dash = await s.svc.getDashboard("alice");
    expect(dash.resumableSessions).toMatchObject([{ sessionId, mode: "review", status: "PAUSED", courseTitle: "Recursion" }]);
    const after = kind(expectOk(await s.svc.resume("alice", sessionId)), "practice_question");
    expect(after.question.id).toBe(before.question.id);

    expect(await s.svc.getView("bob", sessionId)).toMatchObject({ ok: false, error: { code: "not_found" } });
    expect(await s.svc.startReview("bob", { courseId: s.courseId })).toMatchObject({ ok: false, error: { code: "not_found" } });
  });

  test("when every fresh question has been used, nothing is offered", async () => {
    const s = await setup();
    await s.proficient("base-case", "bc-identify-1", "bc-transfer-1");
    for (const q of recursionCurriculum.questions.filter((x) => x.concept_ids.includes("base-case"))) {
      await recordAttempt(s.db, "alice", { sessionId: "history", questionId: q.id, conceptId: "base-case", response: "x", outcome: "incorrect", gradedBy: "deterministic", createdAt: new Date(T0 + 1000) });
    }
    s.clock.at = T0 + 8 * DAY;
    expect((await s.svc.getDashboard("alice")).dueReviews).toEqual([]);
    expect(await s.svc.startReview("alice", { courseId: s.courseId })).toMatchObject({ ok: false, error: { code: "review_unavailable" } });
  });
});

describe("review mode keeps answers independent", () => {
  test("the tutor is closed during a review, just as hints above the nudge are", async () => {
    const s = await setup();
    await s.proficient("base-case", "bc-identify-1", "bc-transfer-1");
    s.clock.at = T0 + 8 * DAY;
    const sessionId = expectOk(await s.svc.startReview("alice", { courseId: s.courseId }));
    expect(await s.svc.askTutor("alice", sessionId, { message: "what is the answer?", history: [] })).toMatchObject({ ok: false, error: { code: "invalid_action" } });
  });
});
