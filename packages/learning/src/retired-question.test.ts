import { describe, expect, test } from "bun:test";
import { recursionCurriculum } from "@tutorio/content";
import { course, learningSession, listUserAttempts, recordAttempt, retireQuestion, seedCurriculum, submitQuestionReport, user, type Db } from "@tutorio/db";
import { createTestDb } from "@tutorio/db/testing";
import { DONT_KNOW_RESPONSE } from "./content";
import { createLearningService, decideKey } from "./index";
import { listExcludedIds } from "./progress";
import { notesBundle } from "./notes/bundle";
import { createFakeGateway } from "./test-support";
import { listAttemptsForFlagging } from "@tutorio/db";
import type { Result } from "./types";

const T0 = Date.now() + 3_600_000;
const SLUG = recursionCurriculum.slug;

function expectOk<T>(r: Result<T>): T {
  if (!r.ok) throw new Error(`${r.error.code}: ${r.error.message}`);
  return r.value;
}

async function setup(): Promise<Db> {
  const db = await createTestDb();
  await seedCurriculum(db, recursionCurriculum);
  for (const id of ["alice", "bob"]) await db.insert(user).values({ id, name: id, email: `${id}@example.com` });
  return db;
}

describe("retired questions", () => {
  test("the service never serves a retired question, and retired ids join the excluded set", async () => {
    const db = await setup();
    const svc = createLearningService({ db, gateway: createFakeGateway().gateway, curriculumSlug: SLUG, now: () => new Date(T0) });
    const aliceCourse = expectOk(await svc.startCourse("alice", { curriculumSlug: SLUG, selfReportedConfidence: "low" }));
    const aliceSession = expectOk(await svc.startSession("alice", { courseId: aliceCourse, targetConceptId: "functions" }));
    const first = expectOk(await svc.getView("alice", aliceSession));
    if (first.kind !== "diagnostic_question" && first.kind !== "practice_question") throw new Error(`unexpected ${first.kind}`);
    const served = first.question.id;

    expect(await retireQuestion(db, served, "admin@example.com", new Date(T0))).toBe("retired");
    expect(await listExcludedIds(db)).toContain(served);

    const bobCourse = expectOk(await svc.startCourse("bob", { curriculumSlug: SLUG, selfReportedConfidence: "low" }));
    const bobSession = expectOk(await svc.startSession("bob", { courseId: bobCourse, targetConceptId: "functions" }));
    let view = expectOk(await svc.getView("bob", bobSession));
    const seen: string[] = [];
    for (let i = 0; i < 12 && (view.kind === "diagnostic_question" || view.kind === "practice_question"); i++) {
      seen.push(view.question.id);
      view = expectOk(
        await svc.submitAnswer("bob", bobSession, {
          questionId: view.question.id,
          response: recursionCurriculum.questions.find((q) => q.id === seen[seen.length - 1])?.expected_answer ?? "",
          selfReportedConfidence: "high",
        }),
      );
      if (view.kind === "feedback" || view.kind === "mastery_summary") view = expectOk(await svc.continue("bob", bobSession));
    }
    expect(seen.length).toBeGreaterThan(0);
    expect(seen).not.toContain(served);
  });

  test("a retired question is not offered as a worked example in study notes", async () => {
    const db = await setup();
    const concept = recursionCurriculum.concepts[0];
    const q = recursionCurriculum.questions.find((x) => x.concept_ids.includes(concept?.id ?? "") && !x.is_transfer && x.answer_type !== "free_text" && x.verification_tier !== "unverified");
    if (concept === undefined || q === undefined) throw new Error("fixture");
    await db.insert(course).values({ id: "c1", userId: "alice", curriculumId: recursionCurriculum.id });
    await db.insert(learningSession).values({ id: "s1", userId: "alice", courseId: "c1", targetConceptId: concept.id, state: "PRACTICE", sessionData: {} as never });
    await recordAttempt(db, "alice", { sessionId: "s1", questionId: q.id, conceptId: concept.id, response: "x", outcome: "correct", gradedBy: "deterministic", createdAt: new Date(T0) });
    const env = {
      db, gateway: null as never, now: () => new Date(T0), newId: () => "id", maxLlmCalls: 60, runs: undefined, defaultSlug: undefined,
      curriculum: () => Promise.resolve(null), forgetCurriculum: () => undefined, codeRunner: null, onGenerationStats: undefined,
    };
    const scope = { userId: "alice", sessionId: null, budgetExceeded: false };
    expect((await notesBundle(env, scope, recursionCurriculum, concept)).examples.map((e) => e.id)).toContain(q.id);
    await retireQuestion(db, q.id, "admin@example.com", new Date(T0));
    expect((await notesBundle(env, scope, recursionCurriculum, concept)).examples.map((e) => e.id)).not.toContain(q.id);
  });

  test("flagging reads a computed I-don't-know boolean, not the response text", async () => {
    const db = await setup();
    const q = recursionCurriculum.questions[0];
    if (q === undefined) throw new Error("fixture");
    await db.insert(course).values({ id: "c1", userId: "alice", curriculumId: recursionCurriculum.id });
    await db.insert(learningSession).values({ id: "s1", userId: "alice", courseId: "c1", targetConceptId: "functions", state: "PRACTICE", sessionData: {} as never });
    const log = (response: string) => recordAttempt(db, "alice", { sessionId: "s1", questionId: q.id, conceptId: "functions", response, outcome: "incorrect", gradedBy: "deterministic", createdAt: new Date(T0) });
    await log(DONT_KNOW_RESPONSE);
    await log("some real answer");
    const rows = await listAttemptsForFlagging(db, new Date(T0 - 1000), DONT_KNOW_RESPONSE);
    expect(rows.map((r) => r.dontKnow).sort()).toEqual([false, true]);
    expect(rows.every((r) => !("response" in r))).toBe(true);
  });
});

test("a warmed learner grades the corrected and cleared legacy key across services and refuses a retired key", async () => {
  const db = await setup();
  let at = T0;
  const now = () => new Date(at);
  const learner = createLearningService({ db, gateway: createFakeGateway().gateway, curriculumSlug: SLUG, now });
  const otherLearner = createLearningService({ db, gateway: createFakeGateway().gateway, curriculumSlug: SLUG, now });
  const open = async (svc: typeof learner, userId: string) => {
    const courseId = expectOk(await svc.startCourse(userId, { curriculumSlug: SLUG, selfReportedConfidence: "low" }));
    const sessionId = expectOk(await svc.startSession(userId, { courseId, targetConceptId: "functions" }));
    const view = expectOk(await svc.getView(userId, sessionId));
    if (view.kind !== "diagnostic_question") throw new Error("Expected the first diagnostic question");
    return { sessionId, questionId: view.question.id };
  };
  await db.insert(user).values({ id: "carol", name: "Carol", email: "carol@example.com" });
  const alice = await open(learner, "alice");
  const bob = await open(otherLearner, "bob");
  const carol = await open(otherLearner, "carol");
  expect(bob.questionId).toBe(alice.questionId);
  const item = recursionCurriculum.questions.find((q) => q.id === alice.questionId);
  if (item?.expected_answer === undefined) throw new Error("Expected a keyed diagnostic question");
  const corrected = item.options?.find((option) => option.id !== item.expected_answer)?.id ?? "935791";
  const report = { questionId: item.id, sessionId: null, reason: "wrong_answer", note: null } as const;
  const limit = { perDay: 2, since: new Date(0) };
  const admin = { kind: "admin", userId: "bob", email: "bob@example.com" } as const;
  await submitQuestionReport(db, "alice", report, limit, now());
  expect(carol.questionId).toBe(item.id);
  expectOk(await otherLearner.submitAnswer("carol", carol.sessionId, { questionId: item.id, response: item.expected_answer, selfReportedConfidence: "high" }));
  expect((await listUserAttempts(db, "carol")).find((row) => row.questionId === item.id)?.outcome).toBe("insufficient_evidence");
  at += 1000;
  expect(await decideKey({ db, now }, admin, item.id, { kind: "verify", value: { kind: "answer", answer: corrected }, holdsMarkScheme: false }))
    .toEqual({ ok: true, value: { status: "verified" } });
  const answer = (svc: typeof learner, userId: string, sessionId: string, response: string) => svc.submitAnswer(
    userId, sessionId, { questionId: item.id, response, selfReportedConfidence: "high" },
  );
  expectOk(await answer(learner, "alice", alice.sessionId, corrected));
  expect((await listUserAttempts(db, "alice")).find((row) => row.questionId === item.id)?.outcome).toBe("correct");
  at += 1000;
  expect(await decideKey({ db, now }, admin, item.id, { kind: "clear" })).toEqual({ ok: true, value: { status: null } });
  const next = expectOk(await answer(otherLearner, "bob", bob.sessionId, item.expected_answer));
  expect((await listUserAttempts(db, "bob")).find((row) => row.questionId === item.id)?.outcome).toBe("correct");
  if (next.kind !== "diagnostic_question") throw new Error("Expected another diagnostic question");
  await retireQuestion(db, next.question.id, admin.email, now());
  expect(await otherLearner.submitAnswer("bob", bob.sessionId, { questionId: next.question.id, response: "a", selfReportedConfidence: "high" }))
    .toMatchObject({ ok: false, error: { code: "wrong_question" } });
  expect(await listUserAttempts(db, "bob")).toHaveLength(1);
});
