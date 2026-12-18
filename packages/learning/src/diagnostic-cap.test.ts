import { describe, expect, test } from "bun:test";
import { recursionCurriculum } from "@tutorio/content";
import { attempt, getMasteryRecord, listMasteryEvents, masteryRecord, seedCurriculum, user, type Db } from "@tutorio/db";
import { createTestDb } from "@tutorio/db/testing";
import { createLearningService, createRunBuffer } from "./index";
import { agentOutput, createFakeGateway } from "./test-support";
import type { LearningService, Result, SessionView } from "./types";

/**
 * README rule: diagnostic answers only steer the plan; they never award more than DEVELOPING. The cap must hold even
 * when earlier evidence (a correct transfer, e.g. a mock) would combine with a correct diagnostic answer into a higher
 * state.
 */
const SLUG = recursionCurriculum.slug;
const CONCEPT = "functions";
const PRIOR = new Date("2025-11-01T00:00:00Z");

/** Every functions item answered correctly. */
const CORRECT: Record<string, string> = Object.fromEntries(
  recursionCurriculum.questions.filter((q) => q.concept_ids.includes(CONCEPT)).map((q) => [q.id, q.expected_answer ?? ""]),
);

function expectOk<T>(r: Result<T>): T {
  if (!r.ok) throw new Error(`${r.error.code}: ${r.error.message}`);
  return r.value;
}

async function harness(): Promise<{ db: Db; svc: LearningService }> {
  const db = await createTestDb();
  await seedCurriculum(db, recursionCurriculum);
  await db.insert(user).values({ id: "alice", name: "alice", email: "alice@example.com" });
  let tick = Date.parse("2026-01-01T00:00:00Z");
  const now = (): Date => new Date((tick += 1000));
  const buffer = createRunBuffer();
  const fake = createFakeGateway(buffer.onRun);
  const teach = { out: agentOutput({ explanation: "Here is the idea. Now try a question." }) };
  fake.script("teacher.explain", teach, teach, teach);
  const svc = createLearningService({ db, gateway: fake.gateway, curriculumSlug: SLUG, now, runs: buffer });
  return { db, svc };
}

/** A session-less attempt made well before the diagnostic (a mock counts as transfer). */
async function priorAttempt(db: Db, id: string, questionId: string, outcome: "correct" | "incorrect", mode: "mock" | "past_paper", minutes: number): Promise<void> {
  await db.insert(attempt).values({
    id, questionId, userId: "alice", conceptId: CONCEPT, response: "x", outcome, gradedBy: "deterministic", mode, maxHintLevel: 0,
    createdAt: new Date(PRIOR.getTime() + minutes * 60_000),
  });
}

async function diagnose(svc: LearningService): Promise<SessionView> {
  const courseId = expectOk(await svc.startCourse("alice", { curriculumSlug: SLUG, selfReportedConfidence: "low" }));
  const sessionId = expectOk(await svc.startSession("alice", { courseId, targetConceptId: CONCEPT }));
  let view = expectOk(await svc.getView("alice", sessionId));
  expect(view.kind).toBe("diagnostic_question");
  while (view.kind === "diagnostic_question") {
    const questionId = view.question.id;
    view = expectOk(await svc.submitAnswer("alice", sessionId, { questionId, response: CORRECT[questionId] ?? "zzz", selfReportedConfidence: "high" }));
  }
  return view;
}

describe("diagnostic answers never award more than DEVELOPING", () => {
  test("a correct transfer already on record plus a correct diagnostic answer stays DEVELOPING", async () => {
    const { db, svc } = await harness();
    await priorAttempt(db, "prior-mock", "fn-transfer-1", "correct", "mock", 0);
    await diagnose(svc);
    expect((await getMasteryRecord(db, "alice", CONCEPT))?.state).toBe("DEVELOPING");
    const events = await listMasteryEvents(db, "alice", CONCEPT);
    expect(events.map((e) => e.toState)).toEqual(["DEVELOPING"]);
  });

  test("a REGRESSED concept is not recovered by a diagnostic answer", async () => {
    const { db, svc } = await harness();
    await priorAttempt(db, "prior-wrong-1", "fn-return-1", "incorrect", "past_paper", 0);
    await priorAttempt(db, "prior-wrong-2", "fn-return-2", "incorrect", "past_paper", 1);
    await priorAttempt(db, "prior-mock", "fn-transfer-1", "correct", "mock", 2);
    await db.insert(masteryRecord).values({ id: "mr-alice-fn", userId: "alice", conceptId: CONCEPT, state: "REGRESSED", regressedAt: PRIOR });
    await diagnose(svc);
    expect((await getMasteryRecord(db, "alice", CONCEPT))?.state).toBe("REGRESSED");
    expect(await listMasteryEvents(db, "alice", CONCEPT)).toEqual([]);
  });

  test("a PROFICIENT concept is not made MASTERED by a diagnostic answer", async () => {
    const { db, svc } = await harness();
    await priorAttempt(db, "prior-right", "fn-return-1", "correct", "past_paper", 0);
    await priorAttempt(db, "prior-mock", "fn-transfer-1", "correct", "mock", 1);
    await db.insert(masteryRecord).values({ id: "mr-alice-fn", userId: "alice", conceptId: CONCEPT, state: "PROFICIENT" });
    await diagnose(svc);
    expect((await getMasteryRecord(db, "alice", CONCEPT))?.state).toBe("PROFICIENT");
    expect(await listMasteryEvents(db, "alice", CONCEPT)).toEqual([]);
  });
});
