import { describe, expect, test } from "bun:test";
import { recursionCurriculum } from "@tutorio/content";
import { eq } from "drizzle-orm";
import type { AnswerType, Curriculum, KeyClass } from "@tutorio/core";
import {
  addKeyEvidence,
  attempt,
  canSeeQuestion,
  course,
  decideQuestionReports,
  learningSession,
  listKeyEvidence,
  listMasteryAttempts,
  listVisibleExtraQuestions,
  loadCurriculum,
  materialUpload,
  module,
  moduleEnrolment,
  pastQuestion,
  pastQuestionContribution,
  question,
  questionStem,
  recomputeKeyStatus,
  recordAttempt,
  recordStandaloneAttempt,
  retireQuestion,
  seedCurriculum,
  submitQuestionReport,
  user,
  withdrawKeyEvidence,
  type Db,
} from "./index";
import { createTestDb } from "./testing";

const T0 = new Date("2026-05-01T10:00:00Z");
const later = (minutes: number): Date => new Date(T0.getTime() + minutes * 60_000);
const limit = { perDay: 10, since: new Date(T0.getTime() - 86_400_000) };

const MOD_CURRICULUM: Curriculum = {
  id: "mod-mth101",
  slug: "mod-unilag-mth101",
  title: "MTH101",
  version: "1",
  status: "generated",
  concepts: [{ id: "mod-mth101:complex", curriculum_id: "mod-mth101", name: "Complex numbers", description: "i squared is -1", prerequisite_concept_ids: [], difficulty: 2 }],
  questions: [],
  misconceptions: [],
};
const CONCEPT = "mod-mth101:complex";
const LEGACY = recursionCurriculum.questions[0];
if (LEGACY === undefined) throw new Error("fixture needs a question");

async function setup(): Promise<Db> {
  const db = await createTestDb();
  await seedCurriculum(db, recursionCurriculum);
  await seedCurriculum(db, MOD_CURRICULUM);
  await db.insert(user).values(["alice", "bob", "carol", "dave"].map((id) => ({ id, name: id, email: `${id}@example.com` })));
  await db.insert(module).values([
    { id: "m-mth101", institution: "UNILAG", programme: "CS", level: 100, semester: "first", code: "MTH101", title: "Elementary Mathematics I", topics: ["Complex numbers"], domain: "math" },
  ]);
  // alice, bob and carol take MTH101; dave does not.
  await db.insert(moduleEnrolment).values(["alice", "bob", "carol"].map((u) => ({ id: `en-${u}`, userId: u, moduleId: "m-mth101" })));
  await db.insert(course).values({ id: "course-alice", userId: "alice", curriculumId: recursionCurriculum.id });
  await db.insert(learningSession).values({ id: "s-alice", userId: "alice", courseId: "course-alice", targetConceptId: "base-case", state: "PRACTICE", sessionData: {} as never });
  await db.insert(materialUpload).values({ id: "up-alice", userId: "alice", moduleId: "m-mth101", kind: "past_paper", fileName: "2022.pdf", mimeType: "application/pdf", sizeBytes: 10, storageKey: "k", status: "ready" });
  return db;
}

interface Item {
  id: string;
  owner: string;
  shared?: boolean;
  confirmed?: boolean;
  sourceKind?: "past_paper" | "assignment";
  answerType?: AnswerType;
  keyClass?: KeyClass;
  expected?: string | null;
  status?: "unkeyed" | "proposed" | "verified" | "disputed";
  aliasOf?: string;
  scrubbed?: boolean;
  needsDiagram?: boolean;
  stem?: string;
}

let position = 1000;
async function addItem(db: Db, it: Item): Promise<void> {
  const sourceKind = it.sourceKind ?? "past_paper";
  let stemId: string | null = null;
  if (it.stem !== undefined) {
    stemId = `stem-${it.id}`;
    await db.insert(questionStem).values({ id: stemId, moduleId: "m-mth101", text: it.stem });
  }
  await db.insert(question).values({
    id: it.id,
    curriculumId: MOD_CURRICULUM.id,
    conceptIds: [CONCEPT],
    variantGroup: `pp-${it.id}`,
    difficulty: 3,
    answerType: it.answerType ?? "exact_value",
    prompt: `Item ${it.id}`,
    expectedAnswer: it.expected ?? null,
    isTransfer: false,
    source: sourceKind,
    verificationTier: "unverified",
    keyStatus: it.status ?? "unkeyed",
    position: position++,
  });
  await db.insert(pastQuestion).values({
    questionId: it.id,
    moduleId: "m-mth101",
    sourceKind,
    itemType: "exact_value",
    keyClass: it.keyClass ?? "computable",
    number: "1a",
    stemId,
    fingerprint: `fp-${it.id}`,
    simhash: "0",
    numberTokens: "",
    confirmedAt: it.confirmed === false ? null : T0,
    aliasOf: it.aliasOf ?? null,
    scrubbedAt: it.scrubbed === true ? T0 : null,
    needsDiagram: it.needsDiagram ?? false,
  });
  await db.insert(pastQuestionContribution).values({ id: `c-${it.id}-${it.owner}`, questionId: it.id, userId: it.owner, number: "1a", sharedAt: it.shared === true ? T0 : null });
}

/** Drizzle queries are thenables, not promises, so `expect().rejects` cannot take them directly. */
async function refused(run: () => PromiseLike<unknown>, message?: string): Promise<void> {
  let error: unknown = null;
  try {
    await run();
  } catch (e) {
    error = e;
  }
  expect(error).toBeInstanceOf(Error);
  if (message !== undefined) expect(String(error)).toContain(message);
}

const keyOf = async (db: Db, id: string) => {
  const [r] = await db.select({ status: question.keyStatus, version: question.keyVersion, rule: question.keyRule, expected: question.expectedAnswer, rubric: question.rubric }).from(question).where(eq(question.id, id));
  return r;
};

describe("key evidence and recomputation (C-4)", () => {
  test("key_version moves only when (status, key) changes; the key is written to the question", async () => {
    const db = await setup();
    await addItem(db, { id: "q1", owner: "alice" });
    const a = await addKeyEvidence(db, { questionId: "q1", source: "tool", verdict: "proposes", value: { kind: "answer", answer: "-1" }, provider: "openrouter" }, later(1));
    expect(a.resolution).toMatchObject({ status: "proposed", rule: "proposed.single_source" });
    expect(a.versionChanged).toBe(true);
    expect(await keyOf(db, "q1")).toMatchObject({ status: "proposed", version: 1, expected: "-1", rule: "proposed.single_source" });

    // A solve from the tool's own provider agrees: still proposed, same key, so no new version.
    const b = await addKeyEvidence(db, { questionId: "q1", source: "solve", verdict: "proposes", value: { kind: "answer", answer: "-1.0" }, provider: "openrouter" }, later(2));
    expect(b.versionChanged).toBe(false);
    expect((await keyOf(db, "q1"))?.version).toBe(1);

    const c = await addKeyEvidence(db, { questionId: "q1", source: "solve", verdict: "proposes", value: { kind: "answer", answer: "-1" }, provider: "gemini" }, later(3));
    expect(c.resolution).toMatchObject({ status: "verified", rule: "computable.tool_agreed" });
    expect(await keyOf(db, "q1")).toMatchObject({ status: "verified", version: 2, expected: "-1" });

    // More agreeing evidence changes nothing.
    expect((await addKeyEvidence(db, { questionId: "q1", source: "mark_scheme", verdict: "proposes", value: { kind: "answer", answer: "-1" } }, later(4))).versionChanged).toBe(false);
    expect((await recomputeKeyStatus(db, "q1", later(5)))).toEqual({ status: "verified", version: 2, changed: false });

    const rows = await listKeyEvidence(db, "q1");
    expect(rows.map((r) => r.keyVersion)).toEqual([0, 1, 1, 2]);
  });

  test("concurrent evidence on one question is applied one at a time (row lock)", async () => {
    const db = await setup();
    await addItem(db, { id: "q1", owner: "alice" });
    await Promise.all([
      addKeyEvidence(db, { questionId: "q1", source: "tool", verdict: "proposes", value: { kind: "answer", answer: "-1" }, provider: "openrouter" }, later(1)),
      addKeyEvidence(db, { questionId: "q1", source: "solve", verdict: "proposes", value: { kind: "answer", answer: "-1" }, provider: "gemini" }, later(1)),
    ]);
    expect(await keyOf(db, "q1")).toMatchObject({ status: "verified", version: 2, expected: "-1" });
    expect((await listKeyEvidence(db, "q1")).map((r) => r.keyVersion).sort()).toEqual([0, 1]);
  });

  test("marking points become the question's rubric; reordered points are the same key", async () => {
    const db = await setup();
    await addItem(db, { id: "essay", owner: "alice", answerType: "free_text", keyClass: "open" });
    const scheme = { points: [{ id: "p1", description: "i squared is -1", marks: 1 }, { id: "p2", description: "conjugate", marks: 1 }], partial_min: 1 };
    await addKeyEvidence(db, { questionId: "essay", source: "mark_scheme", verdict: "proposes", value: { kind: "marking", scheme }, uploadId: "up-alice" }, later(1));
    const k = await keyOf(db, "essay");
    expect(k).toMatchObject({ status: "verified", rule: "open.mark_scheme", version: 1 });
    expect(k?.rubric?.must_include.map((c) => c.id)).toEqual(["p1", "p2"]);
    const reordered = { ...scheme, points: [...scheme.points].reverse() };
    await addKeyEvidence(db, { questionId: "essay", source: "mark_scheme", verdict: "proposes", value: { kind: "marking", scheme: reordered } }, later(2));
    expect((await keyOf(db, "essay"))?.status).toBe("verified");
  });

  test("withdrawing an upload's evidence recomputes (upload delete path)", async () => {
    const db = await setup();
    await addItem(db, { id: "q1", owner: "alice", keyClass: "closed" });
    await addKeyEvidence(db, { questionId: "q1", source: "mark_scheme", verdict: "proposes", value: { kind: "answer", answer: "3" }, uploadId: "up-alice" }, later(1));
    await addKeyEvidence(db, { questionId: "q1", source: "solve", verdict: "proposes", value: { kind: "answer", answer: "3" }, provider: "gemini" }, later(2));
    expect((await keyOf(db, "q1"))?.status).toBe("verified");
    expect(await withdrawKeyEvidence(db, { uploadId: "up-alice" }, later(3))).toBe(1);
    expect(await keyOf(db, "q1")).toMatchObject({ status: "proposed", version: 3 });
    expect(await withdrawKeyEvidence(db, { uploadId: "up-alice" }, later(4))).toBe(0);
    const ids = (await listKeyEvidence(db, "q1")).filter((r) => r.withdrawnAt === null).map((r) => r.id);
    expect(await withdrawKeyEvidence(db, { evidenceIds: ids }, later(5))).toBe(1);
    expect((await keyOf(db, "q1"))?.status).toBe("unkeyed");
    // Withdrawn rows are kept for the audit trail.
    expect(await listKeyEvidence(db, "q1")).toHaveLength(2);
  });

  test("an admin's decision beats a later teacher decision; human rows need a role", async () => {
    const db = await setup();
    await addItem(db, { id: "q1", owner: "alice", keyClass: "closed" });
    await addKeyEvidence(db, { questionId: "q1", source: "human", verdict: "verify", value: { kind: "answer", answer: "5" }, actorRole: "admin", actorId: "dave" }, later(1));
    await addKeyEvidence(db, { questionId: "q1", source: "human", verdict: "dispute", actorRole: "teacher", actorId: "carol" }, later(2));
    expect(await keyOf(db, "q1")).toMatchObject({ status: "verified", expected: "5", rule: "human.verify" });
    await refused(() => addKeyEvidence(db, { questionId: "q1", source: "human", verdict: "verify", value: { kind: "answer", answer: "5" } }, later(3)), "role");
    await refused(() => addKeyEvidence(db, { questionId: "q1", source: "solve", verdict: "verify", value: { kind: "answer", answer: "5" } }, later(3)), "cannot");
    await refused(() => addKeyEvidence(db, { questionId: "q1", source: "ai_review", verdict: "approves" }, later(3)), "review");
    await refused(() => addKeyEvidence(db, { questionId: "q1", source: "solve", verdict: "proposes" }, later(3)), "value");
  });

  test("an alias follows its target's evidence and reports", async () => {
    const db = await setup();
    await addItem(db, { id: "survivor", owner: "alice", keyClass: "closed" });
    await addItem(db, { id: "alias", owner: "bob", keyClass: "closed", aliasOf: "survivor" });
    await addKeyEvidence(db, { questionId: "survivor", source: "mark_scheme", verdict: "proposes", value: { kind: "answer", answer: "7" } }, later(1));
    await addKeyEvidence(db, { questionId: "survivor", source: "solve", verdict: "unsure", provider: "gemini" }, later(2));
    expect(await keyOf(db, "alias")).toMatchObject({ status: "verified", expected: "7", rule: "closed.mark_scheme" });
    expect(await submitQuestionReport(db, "alice", { questionId: "survivor", sessionId: null, reason: "wrong_answer", note: null }, limit, later(3))).toBe("created");
    expect((await keyOf(db, "survivor"))?.status).toBe("disputed");
    expect((await keyOf(db, "alias"))?.status).toBe("disputed");
  });

  test("a legacy question keeps its authored key unless a human verifies a different one", async () => {
    const db = await setup();
    expect(await recomputeKeyStatus(db, LEGACY.id, later(1))).toEqual({ status: null, version: 0, changed: false });
    expect(await keyOf(db, LEGACY.id)).toMatchObject({ status: null, version: 0, rule: null, expected: LEGACY.expected_answer ?? null });
    // Machine evidence never touches a legacy question.
    await addKeyEvidence(db, { questionId: LEGACY.id, source: "mark_scheme", verdict: "proposes", value: { kind: "answer", answer: "nope" } }, later(2));
    expect(await keyOf(db, LEGACY.id)).toMatchObject({ status: null, version: 0, expected: LEGACY.expected_answer ?? null });
    await addKeyEvidence(db, { questionId: LEGACY.id, source: "human", verdict: "verify", value: { kind: "answer", answer: "different" }, actorRole: "admin" }, later(3));
    expect(await keyOf(db, LEGACY.id)).toMatchObject({ status: "verified", version: 1, expected: "different" });
  });
});

describe("wrong-answer reports dispute questions (D-15)", () => {
  test("report -> disputed -> dismissed -> back to legacy, authored key untouched; the shared copy carries the status", async () => {
    const db = await setup();
    expect(await submitQuestionReport(db, "alice", { questionId: LEGACY.id, sessionId: "s-alice", reason: "wrong_answer", note: null }, limit, later(1))).toBe("created");
    expect(await keyOf(db, LEGACY.id)).toMatchObject({ status: "disputed", version: 1, rule: "report.open", expected: LEGACY.expected_answer ?? null });
    const loaded = await loadCurriculum(db, recursionCurriculum.slug);
    expect(loaded?.questions.find((q) => q.id === LEGACY.id)?.key_status).toBe("disputed");
    expect(loaded?.questions.filter((q) => q.id !== LEGACY.id).every((q) => q.key_status === undefined)).toBe(true);

    expect(await decideQuestionReports(db, LEGACY.id, "dismissed", "admin@example.com", later(2))).toBe(1);
    expect(await keyOf(db, LEGACY.id)).toMatchObject({ status: null, version: 2, rule: null, expected: LEGACY.expected_answer ?? null });
  });

  test("other report reasons do not dispute", async () => {
    const db = await setup();
    expect(await submitQuestionReport(db, "alice", { questionId: LEGACY.id, sessionId: "s-alice", reason: "typo", note: null }, limit, later(1))).toBe("created");
    expect(await keyOf(db, LEGACY.id)).toMatchObject({ status: null, version: 0 });
  });

  test("a disputed past item returns to its evidence status only when every open wrong-answer report is closed", async () => {
    const db = await setup();
    await addItem(db, { id: "q1", owner: "alice", keyClass: "closed", shared: true });
    await addKeyEvidence(db, { questionId: "q1", source: "mark_scheme", verdict: "proposes", value: { kind: "answer", answer: "2" } }, later(1));
    await addKeyEvidence(db, { questionId: "q1", source: "solve", verdict: "proposes", value: { kind: "answer", answer: "2" }, provider: "x" }, later(2));
    expect((await keyOf(db, "q1"))?.status).toBe("verified");
    for (const u of ["alice", "bob"]) {
      expect(await submitQuestionReport(db, u, { questionId: "q1", sessionId: null, reason: "wrong_answer", note: null }, limit, later(3))).toBe("created");
    }
    expect((await keyOf(db, "q1"))?.status).toBe("disputed");
    expect(await decideQuestionReports(db, "q1", "reviewed", "admin@example.com", later(4))).toBe(2);
    expect((await keyOf(db, "q1"))?.status).toBe("verified");
  });

  test("retiring closes reports and recomputes", async () => {
    const db = await setup();
    await submitQuestionReport(db, "alice", { questionId: LEGACY.id, sessionId: "s-alice", reason: "wrong_answer", note: null }, limit, later(1));
    expect(await retireQuestion(db, LEGACY.id, "admin@example.com", later(2))).toBe("retired");
    expect((await keyOf(db, LEGACY.id))?.status).toBeNull();
  });

  test("a report with a session must name the student's own session", async () => {
    const db = await setup();
    expect(await submitQuestionReport(db, "bob", { questionId: LEGACY.id, sessionId: "s-alice", reason: "wrong_answer", note: null }, limit, later(1))).toBe("not_found");
    expect((await keyOf(db, LEGACY.id))?.status).toBeNull();
  });
});

describe("visibility of extracted items (D-14, D-21)", () => {
  async function fixture(): Promise<Db> {
    const db = await setup();
    await addItem(db, { id: "alice-private", owner: "alice", status: "verified", expected: "1" });
    await addItem(db, { id: "bob-private", owner: "bob", status: "verified", expected: "1" });
    await addItem(db, { id: "bob-shared", owner: "bob", shared: true, status: "verified", expected: "2", stem: "Let z = 1 + i." });
    await addItem(db, { id: "bob-shared-unkeyed", owner: "bob", shared: true });
    await addItem(db, { id: "bob-assignment", owner: "bob", shared: true, sourceKind: "assignment", status: "verified", expected: "3" });
    await addItem(db, { id: "alice-draft", owner: "alice", confirmed: false, status: "verified", expected: "4" });
    await addItem(db, { id: "alice-alias", owner: "alice", aliasOf: "alice-private", status: "verified", expected: "1" });
    await addItem(db, { id: "alice-scrubbed", owner: "alice", scrubbed: true, status: "verified", expected: "1" });
    await addItem(db, { id: "alice-diagram", owner: "alice", needsDiagram: true, status: "verified", expected: "1" });
    await addItem(db, { id: "alice-open", owner: "alice", keyClass: "open", answerType: "free_text", status: "verified" });
    return db;
  }
  const ids = async (db: Db, u: string, countingOnly = false) => (await listVisibleExtraQuestions(db, u, MOD_CURRICULUM.id, { countingOnly })).map((q) => q.id).sort();

  test("own and shared items only; never another student's private item", async () => {
    const db = await fixture();
    expect(await ids(db, "alice")).toEqual(["alice-diagram", "alice-open", "alice-private", "bob-shared", "bob-shared-unkeyed"]);
    expect(await ids(db, "bob")).toEqual(["bob-assignment", "bob-private", "bob-shared", "bob-shared-unkeyed"]);
    expect(await ids(db, "carol")).toEqual(["bob-shared", "bob-shared-unkeyed"]);
    expect(await ids(db, "dave")).toEqual([]); // not enrolled
    for (const u of ["alice", "carol", "dave"]) {
      expect(await ids(db, u)).not.toContain("bob-private");
      expect(await ids(db, u)).not.toContain("bob-assignment");
    }
  });

  test("countingOnly keeps verified, answerable, non-open items", async () => {
    const db = await fixture();
    expect(await ids(db, "alice", true)).toEqual(["alice-private", "bob-shared"]);
    const shared = (await listVisibleExtraQuestions(db, "carol", MOD_CURRICULUM.id, { countingOnly: true }))[0];
    expect(shared).toMatchObject({ id: "bob-shared", source: "past_paper", key_status: "verified", key_class: "computable", expected_answer: "2" });
    expect(shared?.prompt).toBe("Let z = 1 + i.\n\nItem bob-shared");
  });

  test("withdrawn contributions hide items; a pinned row stays shared", async () => {
    const db = await fixture();
    await db.update(pastQuestionContribution).set({ withdrawnAt: T0 }).where(eq(pastQuestionContribution.questionId, "bob-shared"));
    expect(await ids(db, "carol")).toEqual(["bob-shared-unkeyed"]);
    await db.update(pastQuestion).set({ pinnedShared: true }).where(eq(pastQuestion.questionId, "bob-shared"));
    expect(await ids(db, "carol")).toEqual(["bob-shared", "bob-shared-unkeyed"]);
    // Pinning a row that was never shared does not publish it.
    await db.update(pastQuestion).set({ pinnedShared: true }).where(eq(pastQuestion.questionId, "bob-private"));
    expect(await ids(db, "carol")).not.toContain("bob-private");
  });

  test("the shared curriculum copy never contains extracted items", async () => {
    const db = await fixture();
    expect((await loadCurriculum(db, MOD_CURRICULUM.slug))?.questions).toEqual([]);
    // A re-seed does not delete them as stale.
    await seedCurriculum(db, MOD_CURRICULUM);
    expect(await ids(db, "carol")).toEqual(["bob-shared", "bob-shared-unkeyed"]);
  });

  test("canSeeQuestion", async () => {
    const db = await fixture();
    expect(await canSeeQuestion(db, "alice", "alice-private")).toBe(true);
    expect(await canSeeQuestion(db, "alice", "bob-private")).toBe(false);
    expect(await canSeeQuestion(db, "carol", "bob-shared")).toBe(true);
    expect(await canSeeQuestion(db, "dave", "bob-shared")).toBe(false);
    expect(await canSeeQuestion(db, "alice", "alice-draft")).toBe(false);
    expect(await canSeeQuestion(db, "alice", "alice-alias")).toBe(false);
    expect(await canSeeQuestion(db, "alice", "missing")).toBe(false);
    // Legacy questions: visible with a course on their curriculum.
    expect(await canSeeQuestion(db, "alice", LEGACY.id)).toBe(true);
    expect(await canSeeQuestion(db, "bob", LEGACY.id)).toBe(false);
  });
});

describe("attempts outside sessions and the evidence contract (D-18)", () => {
  test("the session/mode check constraint", async () => {
    const db = await setup();
    await addItem(db, { id: "q1", owner: "alice", status: "verified", expected: "1" });
    const base = { questionId: "q1", userId: "alice", conceptId: CONCEPT, response: "1", outcome: "correct" as const, gradedBy: "deterministic" as const };
    await refused(() => db.insert(attempt).values({ id: "bad1", ...base, mode: "past_paper", sessionId: "s-alice" }).execute());
    await refused(() => db.insert(attempt).values({ id: "bad2", ...base, mode: "session", sessionId: null }).execute());
    const row = await recordStandaloneAttempt(db, "alice", { questionId: "q1", conceptId: CONCEPT, response: "1", outcome: "correct", gradedBy: "deterministic", mode: "past_paper" });
    expect(row).toMatchObject({ sessionId: null, mode: "past_paper" });
    const inSession = await recordAttempt(db, "alice", { sessionId: "s-alice", questionId: LEGACY.id, conceptId: "base-case", response: "x", outcome: "incorrect", gradedBy: "deterministic" });
    expect(inSession?.mode).toBe("session");
  });

  test("listMasteryAttempts: re-graded outcome, voided, mock as transfer, non-counting keys", async () => {
    const db = await setup();
    await addItem(db, { id: "verified", owner: "alice", status: "verified", expected: "1" });
    await addItem(db, { id: "proposed", owner: "alice", status: "proposed", expected: "1" });
    const rec = (id: string, questionId: string, mode: "past_paper" | "mock", minute: number) =>
      recordStandaloneAttempt(db, "alice", { questionId, conceptId: CONCEPT, response: "1", outcome: "incorrect", gradedBy: "deterministic", mode, createdAt: later(minute) }).then(async (r) => {
        await db.update(attempt).set({ id }).where(eq(attempt.id, r.id));
      });
    await rec("a-regraded", "verified", "past_paper", 1);
    await rec("a-voided", "verified", "past_paper", 2);
    await rec("a-mock", "verified", "mock", 3);
    await rec("a-proposed", "proposed", "past_paper", 4);
    await db.update(attempt).set({ regradedOutcome: "correct", regradedAt: later(10) }).where(eq(attempt.id, "a-regraded"));
    await db.update(attempt).set({ voidedAt: later(10) }).where(eq(attempt.id, "a-voided"));
    const list = await listMasteryAttempts(db, "alice", CONCEPT);
    expect(list.map((a) => [a.id, a.outcome, a.is_transfer, a.key_counts])).toEqual([
      ["a-regraded", "correct", false, undefined],
      ["a-voided", "incorrect", false, false],
      ["a-mock", "incorrect", true, undefined],
      ["a-proposed", "incorrect", false, false],
    ]);
  });

  test("legacy attempts keep exactly their old shape", async () => {
    const db = await setup();
    await recordAttempt(db, "alice", { sessionId: "s-alice", questionId: LEGACY.id, conceptId: "base-case", response: "x", outcome: "correct", gradedBy: "deterministic" });
    const [a] = await listMasteryAttempts(db, "alice", "base-case");
    expect(a !== undefined && "key_counts" in a).toBe(false);
  });
});
