import { describe, expect, test } from "bun:test";
import { recursionCurriculum } from "@tutorio/content";
import { course, learningSession, recordAttempt, retireQuestion, seedCurriculum, user, type Db } from "@tutorio/db";
import { createTestDb } from "@tutorio/db/testing";
import { DONT_KNOW_RESPONSE } from "./content";
import { createLearningService } from "./index";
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
