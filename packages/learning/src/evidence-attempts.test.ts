import { describe, expect, test } from "bun:test";
import { recursionCurriculum } from "@tutorio/content";
import type { Curriculum, KeyClass } from "@tutorio/core";
import {
  addKeyEvidence,
  attempt,
  assignment,
  assignmentItem,
  getMasteryRecord,
  listMasteryEvents,
  materialUpload,
  module,
  moduleEnrolment,
  pastPaper,
  pastQuestion,
  pastQuestionContribution,
  question,
  seedCurriculum,
  markAssignmentHelpViewed,
  updateAssignmentMode,
  setPaperSharing,
  user,
  type Db,
} from "@tutorio/db";
import { createTestDb } from "@tutorio/db/testing";
import { eq } from "drizzle-orm";
import { curriculumLoader, type Env } from "./env";
import { createLearningService, fileVisibleQuestionReport, recordEvidenceAttempt } from "./index";
import { createFakeGateway } from "./test-support";
import type { Result, SessionView } from "./types";

const T0 = new Date("2026-05-01T10:00:00Z");
const CONCEPT = "mod-mth101:complex";
const MOD: Curriculum = {
  id: "mod-mth101",
  slug: "mod-unilag-mth101",
  title: "MTH101",
  version: "1",
  status: "published",
  concepts: [{ id: CONCEPT, curriculum_id: "mod-mth101", name: "Complex numbers", description: "i squared is -1", prerequisite_concept_ids: [], difficulty: 2 }],
  questions: [],
  misconceptions: [],
};

function expectOk<T>(r: Result<T>): T {
  if (!r.ok) throw new Error(`${r.error.code}: ${r.error.message}`);
  return r.value;
}

async function setup(): Promise<{ db: Db; env: Env; clock: { t: number } }> {
  const db = await createTestDb();
  await seedCurriculum(db, recursionCurriculum);
  await seedCurriculum(db, MOD);
  await db.insert(user).values(["alice", "bob", "carol"].map((id) => ({ id, name: id, email: `${id}@example.com` })));
  await db.insert(module).values({ id: "m1", institution: "UNILAG", programme: "CS", level: 100, semester: "first", code: "MTH101", title: "Maths", topics: [], domain: "math" });
  await db.insert(moduleEnrolment).values(["alice", "bob"].map((u) => ({ id: `en-${u}`, userId: u, moduleId: "m1" })));
  const clock = { t: T0.getTime() };
  const now = (): Date => new Date((clock.t += 1000));
  const courses = curriculumLoader(db, now);
  const env: Env = {
    db,
    gateway: createFakeGateway().gateway,
    now,
    newId: () => crypto.randomUUID(),
    maxLlmCalls: 20,
    runs: undefined,
    defaultSlug: undefined,
    curriculum: courses.load,
    forgetCurriculum: courses.forget,
    codeRunner: null,
    onGenerationStats: undefined,
  };
  return { db, env, clock };
}

let position = 100;
async function addItem(db: Db, id: string, owner: string, opts: { status?: "unkeyed" | "proposed" | "verified" | "disputed"; shared?: boolean; keyClass?: KeyClass; transfer?: boolean } = {}): Promise<void> {
  await db.insert(question).values({
    id,
    curriculumId: MOD.id,
    conceptIds: [CONCEPT],
    variantGroup: `pp-${id}`,
    difficulty: 3,
    answerType: "exact_value",
    prompt: `Item ${id}`,
    expectedAnswer: "-1",
    isTransfer: opts.transfer ?? false,
    source: "past_paper",
    verificationTier: "unverified",
    keyStatus: opts.status ?? "verified",
    position: position++,
  });
  await db.insert(pastQuestion).values({
    questionId: id, moduleId: "m1", sourceKind: "past_paper", itemType: "exact_value", keyClass: opts.keyClass ?? "computable",
    number: "1", fingerprint: id, simhash: "0", numberTokens: "", confirmedAt: T0,
  });
  await db.insert(pastQuestionContribution).values({ id: `c-${id}`, questionId: id, userId: owner, number: "1", sharedAt: opts.shared === true ? T0 : null });
}

const input = (questionId: string, extra: Partial<Parameters<typeof recordEvidenceAttempt>[2]> = {}) => ({
  questionId, conceptId: CONCEPT, response: "-1", outcome: "correct" as const, gradedBy: "deterministic" as const, mode: "past_paper" as const, maxHintLevel: 0, ...extra,
});
const attemptsOf = async (db: Db, u: string) => db.select().from(attempt).where(eq(attempt.userId, u));

describe("recordEvidenceAttempt (C-5)", () => {
  test("records a session-less attempt and applies mastery from a verified key", async () => {
    const { db, env } = await setup();
    await addItem(db, "v1", "alice");
    const r = expectOk(await recordEvidenceAttempt(env, "alice", input("v1")));
    expect(r.mastery.state).toBe("DEVELOPING");
    const [row] = await attemptsOf(db, "alice");
    expect(row).toMatchObject({ id: r.attemptId, sessionId: null, mode: "past_paper", questionId: "v1" });
    expect((await getMasteryRecord(db, "alice", CONCEPT))?.state).toBe("DEVELOPING");
  });

  test("refuses a question the student cannot see, and records nothing", async () => {
    const { db, env } = await setup();
    await addItem(db, "bob-private", "bob");
    expect(await recordEvidenceAttempt(env, "alice", input("bob-private"))).toMatchObject({ ok: false, error: { code: "not_found" } });
    expect(await recordEvidenceAttempt(env, "carol", input("bob-private"))).toMatchObject({ ok: false, error: { code: "not_found" } });
    expect(await recordEvidenceAttempt(env, "alice", input("missing"))).toMatchObject({ ok: false, error: { code: "not_found" } });
    // A shared item needs enrolment: carol is not enrolled.
    await addItem(db, "bob-shared", "bob", { shared: true });
    expect(await recordEvidenceAttempt(env, "carol", input("bob-shared"))).toMatchObject({ ok: false, error: { code: "not_found" } });
    expect((await recordEvidenceAttempt(env, "alice", input("bob-shared"))).ok).toBe(true);
    expect(await attemptsOf(db, "carol")).toEqual([]);
  });

  test("validates the input", async () => {
    const { db, env } = await setup();
    await addItem(db, "v1", "alice");
    expect(await recordEvidenceAttempt(env, "alice", input("v1", { maxHintLevel: 6 }))).toMatchObject({ ok: false, error: { code: "invalid_input" } });
    expect(await recordEvidenceAttempt(env, "alice", input("v1", { conceptId: "base-case" }))).toMatchObject({ ok: false, error: { code: "invalid_input" } });
    expect(await recordEvidenceAttempt(env, "alice", input("v1", { mode: "session" as never }))).toMatchObject({ ok: false, error: { code: "invalid_input" } });
    expect(await attemptsOf(db, "alice")).toEqual([]);
  });

  test("an attempt on a key that does not count is stored but never moves mastery", async () => {
    const { db, env } = await setup();
    for (const [id, status, cls] of [["p", "proposed", "computable"], ["u", "unkeyed", "closed"], ["d", "disputed", "closed"], ["o", "verified", "open"]] as const) {
      await addItem(db, id, "alice", { status, keyClass: cls });
      const r = expectOk(await recordEvidenceAttempt(env, "alice", input(id)));
      expect(r.mastery).toEqual({ state: "UNKNOWN", event: null });
    }
    expect(await attemptsOf(db, "alice")).toHaveLength(4);
    expect(await listMasteryEvents(db, "alice", CONCEPT)).toEqual([]);
  });

  test("a mock attempt counts as a transfer item", async () => {
    const { db, env } = await setup();
    await addItem(db, "v1", "alice");
    await addItem(db, "v2", "alice");
    expectOk(await recordEvidenceAttempt(env, "alice", input("v1")));
    const r = expectOk(await recordEvidenceAttempt(env, "alice", input("v2", { mode: "mock" })));
    expect(r.mastery.state).toBe("PROFICIENT");
  });

  test("an answer after a Help solution (hint 5) does not raise mastery", async () => {
    const { db, env } = await setup();
    await addItem(db, "v1", "alice");
    await db.update(question).set({ source: "assignment" }).where(eq(question.id, "v1"));
    await db.update(pastQuestion).set({ sourceKind: "assignment" }).where(eq(pastQuestion.questionId, "v1"));
    await db.insert(assignment).values({ id: "as-help", userId: "alice", moduleId: "m1", title: "Homework", mode: "help", status: "ready" });
    await db.insert(assignmentItem).values({ id: "ai-help", assignmentId: "as-help", position: 0, questionId: "v1" });
    expect(await markAssignmentHelpViewed(db, "alice", "as-help", "v1", { steps: ["step"], finalAnswer: "-1", verified: true, keyVersion: 0, keyStatus: "verified" }, T0)).toBe(true);
    const r = expectOk(await recordEvidenceAttempt(env, "alice", input("v1", { mode: "assignment_guided", maxHintLevel: 0 })));
    expect(r.mastery.state).toBe("UNKNOWN");
    expect(await getMasteryRecord(db, "alice", CONCEPT)).toBeNull();
  });

  test("the attempt and the mastery change commit together", async () => {
    const { db, env } = await setup();
    await addItem(db, "v1", "alice");
    let calls = 0;
    const failing: Env = {
      ...env,
      now: () => {
        calls += 1;
        if (calls > 1) throw new Error("boom");
        return T0;
      },
    };
    let error: unknown = null;
    try {
      await recordEvidenceAttempt(failing, "alice", input("v1"));
    } catch (e) {
      error = e;
    }
    expect(String(error)).toContain("boom");
    expect(await attemptsOf(db, "alice")).toEqual([]);
    expect(await getMasteryRecord(db, "alice", CONCEPT)).toBeNull();
  });
});

describe("assignment Help exposure is atomic with attempt recording", () => {
  test("a stale Guided submit after Help was viewed is stored at hint level 5", async () => {
    const { db, env } = await setup();
    await db.insert(assignment).values({ id: "as-1", userId: "alice", moduleId: "m1", title: "Homework", mode: "help", status: "ready" });
    await db.insert(question).values({ id: "aq-1", curriculumId: MOD.id, conceptIds: [CONCEPT], variantGroup: "as-aq-1", difficulty: 3, answerType: "exact_value", prompt: "What is i squared?", expectedAnswer: "-1", isTransfer: false, source: "assignment", verificationTier: "unverified", position: position++, keyStatus: "verified" });
    await db.insert(pastQuestion).values({ questionId: "aq-1", moduleId: "m1", sourceKind: "assignment", itemType: "exact_value", keyClass: "computable", number: "1", fingerprint: "aq-1", simhash: "0", numberTokens: "", confirmedAt: T0 });
    await db.insert(pastQuestionContribution).values({ id: "ac-aq-1", questionId: "aq-1", userId: "alice", number: "1" });
    await db.insert(assignmentItem).values({ id: "ai-aq-1", assignmentId: "as-1", position: 0, questionId: "aq-1" });
    expect(await markAssignmentHelpViewed(db, "alice", "as-1", "aq-1", { steps: ["step"], finalAnswer: "-1", verified: true, keyVersion: 0, keyStatus: "verified" }, T0)).toBe(true);
    expect(await updateAssignmentMode(db, "alice", "as-1", "guided", T0)).toBe(true);
    // The request began in Guided and submitted after an LLM grading delay. Persisted Help exposure wins.
    expectOk(await recordEvidenceAttempt(env, "alice", { questionId: "aq-1", conceptId: CONCEPT, response: "-1", outcome: "correct", gradedBy: "deterministic", mode: "assignment_guided", maxHintLevel: 0 }));
    const [saved] = await db.select({ mode: attempt.mode, maxHintLevel: attempt.maxHintLevel }).from(attempt).where(eq(attempt.questionId, "aq-1"));
    expect(saved).toEqual({ mode: "assignment_help", maxHintLevel: 5 });
  });
});

describe("reports and sessions see visible past items (E-006)", () => {
  test("a wrong-answer report on a visible past item disputes it; an invisible one is refused", async () => {
    const { db, env } = await setup();
    await addItem(db, "bob-shared", "bob", { shared: true });
    await addItem(db, "bob-private", "bob");
    expect(await fileVisibleQuestionReport(env, "alice", { questionId: "bob-private", reason: "wrong_answer" })).toMatchObject({ ok: false, error: { code: "not_found" } });
    expect(await fileVisibleQuestionReport(env, "alice", { questionId: "bob-shared", reason: "wrong_answer", note: "I get 1" })).toEqual({ ok: true, value: { created: true } });
    const [q] = await db.select({ status: question.keyStatus }).from(question).where(eq(question.id, "bob-shared"));
    expect(q?.status).toBe("disputed");
    // A disputed item stops counting: alice's answer on it no longer moves mastery.
    expect(expectOk(await recordEvidenceAttempt(env, "alice", input("bob-shared"))).mastery).toEqual({ state: "UNKNOWN", event: null });
  });

  test("a module course session serves visible counting past items and never another student's private item", async () => {
    const { db } = await setup();
    await addItem(db, "alice-own", "alice");
    await addItem(db, "bob-shared", "bob", { shared: true });
    await addItem(db, "bob-shared-proposed", "bob", { shared: true, status: "proposed" });
    await addItem(db, "bob-private", "bob");
    await addItem(db, "bob-transfer", "bob", { shared: true, transfer: true });
    const svc = createLearningService({ db, gateway: createFakeGateway().gateway, now: () => new Date() });
    const courseId = expectOk(await svc.startCourse("alice", { curriculumSlug: MOD.slug, selfReportedConfidence: "low" }));
    const sessionId = expectOk(await svc.startSession("alice", { courseId, targetConceptId: CONCEPT }));
    const served: string[] = [];
    let view: SessionView = expectOk(await svc.getView("alice", sessionId));
    expect(view.kind).toBe("diagnostic_question");
    const diagnostic: string[] = [];
    for (let guard = 0; guard < 20 && view.kind !== "completed" && view.kind !== "mastery_summary"; guard++) {
      if (view.kind === "practice_question" || view.kind === "diagnostic_question") {
        if (view.kind === "diagnostic_question") diagnostic.push(view.question.id);
        served.push(view.question.id);
        view = expectOk(await svc.submitAnswer("alice", sessionId, { questionId: view.question.id, response: "-1", selfReportedConfidence: "high" }));
      } else {
        const next = await svc.continue("alice", sessionId);
        if (!next.ok) break;
        view = next.value;
      }
    }
    expect(diagnostic).toEqual(["alice-own", "bob-shared"]);
    expect(served.length).toBeGreaterThan(0);
    for (const id of served) expect(["alice-own", "bob-shared", "bob-transfer"]).toContain(id);
    expect(served).not.toContain("bob-private");
    expect(served).not.toContain("bob-shared-proposed");
    expect((await getMasteryRecord(db, "alice", CONCEPT))?.state).toMatch(/DEVELOPING|PROFICIENT/);
  });

  test("rejects a lesson answer when a shared key or consent changes during grading", async () => {
    const { db, env } = await setup();
    await addItem(db, "while-grading", "bob");
    await db.insert(materialUpload).values({
      id: "bob-upload", userId: "bob", moduleId: "m1", kind: "past_paper", fileName: "paper.pdf",
      mimeType: "application/pdf", sizeBytes: 10, storageKey: "fixture", status: "ready",
    });
    await db.insert(pastPaper).values({ id: "bob-paper", userId: "bob", moduleId: "m1", uploadId: "bob-upload", status: "confirmed" });
    await db.update(pastQuestionContribution).set({ paperId: "bob-paper", uploadId: "bob-upload" })
      .where(eq(pastQuestionContribution.questionId, "while-grading"));
    const verify = (answer: string) => addKeyEvidence(db, {
      questionId: "while-grading", source: "human", verdict: "verify", actorRole: "admin",
      value: { kind: "answer", answer },
    }, env.now());
    await verify("2*x");
    await setPaperSharing(db, "bob", "bob-paper", true, env.now());

    let start = () => {};
    let unblock = Promise.resolve();
    const svc = createLearningService({
      db, gateway: createFakeGateway().gateway, now: env.now,
      mathChecker: { async check() { start(); await unblock; return "equivalent"; } },
    });
    const courseId = expectOk(await svc.startCourse("alice", { curriculumSlug: MOD.slug, selfReportedConfidence: "low" }));
    const sessionId = expectOk(await svc.startSession("alice", { courseId, targetConceptId: CONCEPT }));
    let view = expectOk(await svc.getView("alice", sessionId));
    for (let i = 0; i < 8 && view.kind !== "practice_question" && view.kind !== "diagnostic_question"; i += 1) {
      view = expectOk(await svc.continue("alice", sessionId));
    }
    if (view.kind !== "practice_question" && view.kind !== "diagnostic_question") throw new Error("No extracted question was served");
    expect(view.question.id).toBe("while-grading");

    for (const change of [() => verify("3*x"), () => setPaperSharing(db, "bob", "bob-paper", false, env.now())]) {
      const grading = new Promise<void>((resolve) => { start = resolve; });
      let finish = () => {};
      unblock = new Promise<void>((resolve) => { finish = resolve; });
      const submitting = svc.submitAnswer("alice", sessionId, {
        questionId: "while-grading", response: "x+x", selfReportedConfidence: "high",
      });
      expect(await Promise.race([grading.then(() => true), submitting.then(() => false)])).toBe(true);
      try {
        await change();
      } finally {
        finish();
      }
      expect(await submitting).toMatchObject({ ok: false, error: { code: "conflict" } });
      expect(await attemptsOf(db, "alice")).toEqual([]);
    }
    expect(await svc.submitAnswer("alice", sessionId, {
      questionId: "while-grading", response: "x+x", selfReportedConfidence: "high",
    })).toMatchObject({ ok: false, error: { code: "not_found" } });
  });

  test("a wrong-answer report in a session stops the question being served at once", async () => {
    const { db } = await setup();
    const svc = createLearningService({ db, gateway: createFakeGateway().gateway, curriculumSlug: recursionCurriculum.slug, now: () => new Date() });
    const courseId = expectOk(await svc.startCourse("alice", { curriculumSlug: recursionCurriculum.slug, selfReportedConfidence: "low" }));
    const sessionId = expectOk(await svc.startSession("alice", { courseId, targetConceptId: "base-case" }));
    const view = expectOk(await svc.getView("alice", sessionId));
    if (view.kind !== "diagnostic_question" && view.kind !== "practice_question") throw new Error(`unexpected ${view.kind}`);
    expect(await svc.reportQuestion("alice", sessionId, { questionId: view.question.id, reason: "wrong_answer" })).toEqual({ ok: true, value: { created: true } });
    const [q] = await db.select({ status: question.keyStatus }).from(question).where(eq(question.id, view.question.id));
    expect(q?.status).toBe("disputed");
    // A new session for the same concept does not serve it.
    const other = expectOk(await svc.startSession("alice", { courseId, targetConceptId: "base-case" }));
    const v2 = expectOk(await svc.getView("alice", other));
    if (v2.kind === "diagnostic_question" || v2.kind === "practice_question") expect(v2.question.id).not.toBe(view.question.id);
  });
});
