import { expect, test } from "bun:test";
import { recursionCurriculum } from "@tutorio/content";
import type { Reviewer } from "@tutorio/core";
import {
  addKeyEvidence, canSeeQuestion, getKeyReviewItem, getPracticeItem, grantTeacherRole, listKeyEvidence, listPaperItems, listRetiredQuestionIds,
  listTeacherGrants, module, moduleEnrolment, pastQuestion, pastQuestionContribution, question, releaseUploadItems, revokeTeacherRole,
  seedCurriculum, setPaperSharing, submitQuestionReport, withdrawKeyEvidence,
} from "@tutorio/db";
import { eq, inArray, sql } from "drizzle-orm";
import { decideKey } from "./review";
import { addItem, fixture } from "./test-fixtures";

const admin = { kind: "admin", userId: "bob", email: "bob@example.com" } satisfies Reviewer;
const teacher = { kind: "teacher", userId: "alice", institution: "UNILAG", moduleCodes: ["MTH101"] } satisfies Reviewer;
const value = { kind: "answer", answer: "6" } as const;
const verify = { kind: "verify", value, holdsMarkScheme: false } as const;

test("keeps admin decisions above teacher decisions and retains earlier decisions after clearing", async () => {
  const f = await fixture();
  await addItem(f.db, "teacher-first");
  await addItem(f.db, "admin-first");
  expect(await grantTeacherRole(f.db, admin, "alice@example.com", "UNILAG", ["MTH101"], f.now())).toBe("granted");
  for (const id of ["teacher-first", "admin-first"]) {
    await addKeyEvidence(f.db, { questionId: id, source: "solve", verdict: "proposes", provider: "solver", value }, f.now());
  }
  const limit = { perDay: 2, since: new Date(0) };
  await submitQuestionReport(f.db, "alice", {
    questionId: "teacher-first", sessionId: null, reason: "wrong_answer", note: "Check the answer.",
  }, limit, f.now());
  await submitQuestionReport(f.db, "bob", {
    questionId: "teacher-first", sessionId: null, reason: "unclear", note: "Check the wording.",
  }, limit, f.now());

  expect(await decideKey(f, teacher, "teacher-first", verify)).toEqual({ ok: true, value: { status: "verified" } });
  expect((await getKeyReviewItem(f.db, "teacher-first"))?.reports).toMatchObject([{ reason: "unclear" }]);
  expect(await decideKey(f, admin, "teacher-first", { kind: "dispute", note: "The source is ambiguous." }))
    .toEqual({ ok: true, value: { status: "disputed" } });
  expect(await decideKey(f, admin, "admin-first", verify)).toEqual({ ok: true, value: { status: "verified" } });
  expect(await decideKey(f, teacher, "admin-first", { kind: "dispute", note: "The source is ambiguous." }))
    .toEqual({ ok: true, value: { status: "verified" } });

  expect(await decideKey(f, admin, "teacher-first", { kind: "clear" })).toEqual({ ok: true, value: { status: "proposed" } });
  const detail = await getKeyReviewItem(f.db, "teacher-first");
  expect(detail?.evidence).toMatchObject([
    { label: "Solver 1", withdrawnAt: null },
    { label: "Teacher", verdict: "verify" },
    { label: "Admin", verdict: "dispute" },
  ]);
  expect(detail?.evidence[1]?.withdrawnAt).toBeInstanceOf(Date);
  expect(detail?.evidence[2]?.withdrawnAt).toBeInstanceOf(Date);
  expect(detail?.expectedAnswer).toBe("6");
});

test("pins only already shared past-paper items and removes a pin when an admin overrides it", async () => {
  const f = await fixture();
  await addItem(f.db, "private", { status: "proposed" });
  await addItem(f.db, "shared", { status: "proposed" });
  await addItem(f.db, "assignment", { status: "proposed" });
  await f.db.update(pastQuestion).set({ sourceKind: "assignment" }).where(eq(pastQuestion.questionId, "assignment"));
  await f.db.update(pastQuestionContribution).set({ sharedAt: f.now() }).where(inArray(pastQuestionContribution.questionId, ["shared", "assignment"]));
  await f.db.insert(moduleEnrolment).values({ id: "bob-m1", userId: "bob", moduleId: "m1" });

  const pinnedVerify = { ...verify, holdsMarkScheme: true };
  for (const id of ["private", "assignment"]) {
    expect(await decideKey(f, admin, id, pinnedVerify)).toMatchObject({ ok: false, error: { code: "invalid_input" } });
    expect((await getKeyReviewItem(f.db, id))?.pinnedShared).toBe(false);
    expect(await canSeeQuestion(f.db, "bob", id)).toBe(false);
  }
  expect(await decideKey(f, admin, "private", verify)).toEqual({ ok: true, value: { status: "verified" } });
  expect(await canSeeQuestion(f.db, "bob", "private")).toBe(false);

  expect(await grantTeacherRole(f.db, admin, "alice@example.com", "UNILAG", null, f.now())).toBe("granted");
  expect(await decideKey(f, teacher, "shared", pinnedVerify)).toEqual({ ok: true, value: { status: "verified" } });
  expect((await getKeyReviewItem(f.db, "shared"))?.pinnedShared).toBe(true);
  expect(await decideKey(f, admin, "shared", { kind: "dispute", note: "The sources disagree." })).toEqual({ ok: true, value: { status: "disputed" } });
  expect((await getKeyReviewItem(f.db, "shared"))?.pinnedShared).toBe(false);
  expect(await decideKey(f, teacher, "shared", pinnedVerify)).toEqual({ ok: true, value: { status: "disputed" } });
  expect((await getKeyReviewItem(f.db, "shared"))?.pinnedShared).toBe(false);
});

test("a reviewer-held key keeps a shared question available after its last paper opts out", async () => {
  const f = await fixture();
  await addItem(f.db, "pinned");
  await f.db.insert(moduleEnrolment).values({ id: "bob-m1", userId: "bob", moduleId: "m1" });
  await addKeyEvidence(f.db, {
    questionId: "pinned", source: "mark_scheme", verdict: "proposes",
    value: { kind: "answer", answer: "3" }, uploadId: "up-paper",
  }, f.now());
  await setPaperSharing(f.db, "alice", "paper-1", true, f.now());
  expect(await decideKey(f, admin, "pinned", { ...verify, holdsMarkScheme: true }))
    .toEqual({ ok: true, value: { status: "verified" } });
  expect(await setPaperSharing(f.db, "alice", "paper-1", false, f.now())).toEqual({ merged: 0, split: 1 });
  const [privateItem] = await listPaperItems(f.db, "alice", { paperId: "paper-1" });
  if (privateItem === undefined) throw new Error("The paper is missing the private copy");
  expect(privateItem.practiceId).not.toBe("pinned");
  expect(await getPracticeItem(f.db, "bob", "pinned")).toMatchObject({ keyStatus: "verified", question: { expected_answer: "6" } });
  expect(await getPracticeItem(f.db, "bob", privateItem.practiceId)).toBeNull();
  expect(await getPracticeItem(f.db, "alice", privateItem.practiceId)).toMatchObject({ keyStatus: "proposed", question: { expected_answer: "3" } });
  expect(await decideKey(f, admin, "pinned", { kind: "clear" })).toEqual({ ok: true, value: { status: "unkeyed" } });
  expect(await getPracticeItem(f.db, "bob", "pinned")).toBeNull();
});

test("checks live role and scope and validates the key format on every decision", async () => {
  const f = await fixture();
  await addItem(f.db, "choice", { answerType: "multiple_choice", options: [{ id: "a", text: "3" }, { id: "b", text: "6" }], status: "proposed" });
  await addItem(f.db, "open", { keyClass: "open", marks: 2, status: "proposed" });
  await f.db.insert(module).values({
    id: "m2", institution: "UNILAG", programme: "CS", level: 100, semester: "first",
    code: "MTH102", title: "Maths", topics: [], domain: "math",
  });
  await addItem(f.db, "out-of-scope", { status: "proposed" });
  await f.db.update(pastQuestion).set({ moduleId: "m2" }).where(eq(pastQuestion.questionId, "out-of-scope"));
  expect(await grantTeacherRole(f.db, admin, "alice@example.com", "UNILAG", ["MTH101"], f.now())).toBe("granted");
  const hidden = { ok: false, error: { code: "not_found" } };
  expect(await decideKey(f, teacher, "out-of-scope", verify)).toMatchObject(hidden);
  expect(await decideKey(f, teacher, "choice", { kind: "retire" })).toMatchObject(hidden);
  expect(await decideKey(f, teacher, "choice", { kind: "clear" })).toMatchObject(hidden);
  expect(await decideKey(f, teacher, "open", { ...verify, value: { kind: "marking", scheme: { points: [{ id: "p1", description: "[redacted]", marks: 2 }], partial_min: 1 } } })).toMatchObject({ ok: false, error: { code: "invalid_input" } });
  expect(await decideKey(f, teacher, "choice", verify)).toMatchObject({ ok: false, error: { code: "invalid_input" } });
  expect(await decideKey(f, teacher, "choice", { kind: "dispute", note: "   " })).toMatchObject({ ok: false, error: { code: "invalid_input" } });
  expect(await decideKey(f, teacher, "choice", { ...verify, value: { kind: "answer", answer: "b" } })).toEqual({ ok: true, value: { status: "verified" } });

  expect(await decideKey(f, teacher, "open", verify)).toMatchObject({ ok: false, error: { code: "invalid_input" } });
  const marking = { kind: "marking", scheme: { points: [{ id: "p1", description: "Defines an invariant", marks: 2 }], partial_min: 1 } } as const;
  expect(await decideKey(f, teacher, "open", {
    ...verify, value: { ...marking, scheme: { ...marking.scheme, points: [...marking.scheme.points] } },
  })).toEqual({ ok: true, value: { status: "verified" } });
  expect((await getKeyReviewItem(f.db, "open"))?.evidence).toMatchObject([{ value: marking }]);

  const [grant] = await listTeacherGrants(f.db, admin);
  if (grant === undefined) throw new Error("Missing grant");
  expect(await revokeTeacherRole(f.db, admin, grant.id, f.now())).toBe(true);
  expect(await decideKey(f, teacher, "choice", { kind: "dispute", note: "Stale session" })).toMatchObject(hidden);
  expect(await decideKey(f, admin, "choice", { kind: "retire" })).toEqual({ ok: true, value: { status: null } });
  expect(await getKeyReviewItem(f.db, "choice")).toBeNull();
  expect(await listRetiredQuestionIds(f.db)).toContain("choice");
});

test("a retry leaves a newer wrong-answer report open and same-clock decisions are ordered", async () => {
  const f = await fixture();
  await addItem(f.db, "retry", { status: "proposed" });
  const at = f.now();
  const deps = { db: f.db, now: () => at, requestId: crypto.randomUUID() };
  expect(await decideKey(deps, admin, "retry", verify)).toEqual({ ok: true, value: { status: "verified" } });
  await submitQuestionReport(f.db, "alice", { questionId: "retry", sessionId: null, reason: "wrong_answer", note: "Check the sign again." }, { perDay: 2, since: new Date(0) }, at);
  expect(await decideKey(deps, admin, "retry", verify)).toEqual({ ok: true, value: { status: "disputed" } });
  expect(await getKeyReviewItem(f.db, "retry")).toMatchObject({
    rule: "report.open",
    evidence: [{ label: "Admin", verdict: "verify" }],
    reports: [{ reason: "wrong_answer" }],
  });
  expect(await decideKey({ ...deps, requestId: crypto.randomUUID() }, admin, "retry", { kind: "dispute", note: "Wrong sign." }))
    .toEqual({ ok: true, value: { status: "disputed" } });
  expect(await getKeyReviewItem(f.db, "retry")).toMatchObject({
    rule: "human.dispute",
    evidence: [{ label: "Admin", verdict: "verify" }, { label: "Admin", verdict: "dispute" }],
    reports: [],
  });
});

test("clearing a corrected legacy key restores its original authored answer", async () => {
  const f = await fixture();
  await seedCurriculum(f.db, recursionCurriculum);
  const original = recursionCurriculum.questions.find((item) => item.answer_type === "multiple_choice" && typeof item.expected_answer === "string");
  const replacement = original?.options?.find((option) => option.id !== original.expected_answer);
  if (original?.expected_answer === undefined || replacement === undefined) throw new Error("Legacy choice fixture needs an alternative");
  await submitQuestionReport(f.db, "alice", { questionId: original.id, sessionId: null, reason: "wrong_answer", note: null }, { perDay: 2, since: new Date(0) }, f.now());

  expect(await decideKey(f, admin, original.id, { ...verify, value: { kind: "answer", answer: replacement.id } }))
    .toEqual({ ok: true, value: { status: "verified" } });
  expect((await getKeyReviewItem(f.db, original.id))?.expectedAnswer).toBe(replacement.id);

  expect(await decideKey(f, admin, original.id, { kind: "clear" })).toEqual({ ok: true, value: { status: null } });
  expect((await getKeyReviewItem(f.db, original.id))?.expectedAnswer).toBe(original.expected_answer);

  // A new authored revision is the baseline for a later review, even if a fresh report keeps the status disputed.
  await f.db.update(question).set({ expectedAnswer: replacement.id }).where(eq(question.id, original.id));
  const limit = { perDay: 2, since: new Date(0) };
  const report = { questionId: original.id, sessionId: null, reason: "wrong_answer", note: null } as const;
  await submitQuestionReport(f.db, "alice", report, limit, f.now());
  await decideKey(f, admin, original.id, { ...verify, value: { kind: "answer", answer: original.expected_answer } });
  await submitQuestionReport(f.db, "bob", report, limit, f.now());
  const [before] = await f.db.select({ version: question.keyVersion }).from(question).where(eq(question.id, original.id));
  if (before === undefined) throw new Error("Missing legacy question");

  expect(await decideKey(f, admin, original.id, { kind: "clear" })).toEqual({ ok: true, value: { status: "disputed" } });
  expect((await getKeyReviewItem(f.db, original.id))?.expectedAnswer).toBe(replacement.id);
  expect(await f.db.select({ version: question.keyVersion }).from(question).where(eq(question.id, original.id)))
    .toEqual([{ version: before.version + 1 }]);
});

test("a repeated clear cannot withdraw a decision entered after the clear", async () => {
  const f = await fixture();
  await addItem(f.db, "clear-retry", { status: "proposed" });
  await decideKey(f, admin, "clear-retry", verify);
  const item = await getKeyReviewItem(f.db, "clear-retry");
  const lastDecision = item?.evidence.at(-1)?.createdAt;
  if (lastDecision === undefined) throw new Error("Expected a human decision");
  const clear = { kind: "clear" } as const;
  const deps = { ...f, expectedLastDecisionAt: lastDecision.toISOString() };

  expect(await decideKey(deps, admin, "clear-retry", clear)).toEqual({ ok: true, value: { status: "unkeyed" } });
  expect(await decideKey(deps, admin, "clear-retry", clear)).toEqual({ ok: true, value: { status: "unkeyed" } });
  await decideKey(f, admin, "clear-retry", verify);
  expect(await decideKey(deps, admin, "clear-retry", clear)).toMatchObject({ ok: false, error: { code: "conflict" } });
  expect(await getKeyReviewItem(f.db, "clear-retry")).toMatchObject({ status: "verified" });
});

test("the effective marking scheme keeps its marks, and only a winning correction advances the key version", async () => {
  const f = await fixture();
  await addItem(f.db, "weighted", { keyClass: "open", marks: 4, status: "proposed" });
  expect(await grantTeacherRole(f.db, admin, "alice@example.com", "UNILAG", ["MTH101"], f.now())).toBe("granted");
  const marking = (first: number) => ({
    kind: "marking" as const,
    scheme: { points: [
      { id: "p1", description: "Define the invariant", marks: first },
      { id: "p2", description: "Apply the invariant", marks: 4 - first },
    ], partial_min: 1 },
  });
  const confirm = (reviewer: Reviewer, first: number) => decideKey(f, reviewer, "weighted", {
    kind: "verify", value: marking(first), holdsMarkScheme: false,
  });
  const version = async () => (await f.db.select({ version: question.keyVersion }).from(question).where(eq(question.id, "weighted")))[0]?.version;
  expect(await confirm(admin, 3)).toEqual({ ok: true, value: { status: "verified" } });
  expect(await version()).toBe(1);
  expect(await confirm(teacher, 1)).toEqual({ ok: true, value: { status: "verified" } });
  expect(await version()).toBe(1);
  expect(await getKeyReviewItem(f.db, "weighted")).toMatchObject({ currentMarking: marking(3).scheme });
  expect(await confirm(admin, 1)).toEqual({ ok: true, value: { status: "verified" } });
  expect(await version()).toBe(2);
  expect(await getKeyReviewItem(f.db, "weighted")).toMatchObject({ currentMarking: marking(1).scheme });
});

test.skipIf(!process.env["TEST_DATABASE_URL"])("upload release and evidence withdrawal wait for a human review's module lock in PostgreSQL", async () => {
  const f = await fixture();
  await addItem(f.db, "release-race");
  await addKeyEvidence(f.db, {
    questionId: "release-race", source: "mark_scheme", verdict: "proposes", value, uploadId: "up-paper",
  }, f.now());

  let locked: () => void = () => undefined;
  let resume: () => void = () => undefined;
  const ready = new Promise<void>((resolve) => { locked = resolve; });
  const resumeReview = new Promise<void>((resolve) => { resume = resolve; });
  const human = f.db.transaction(async (tx) => {
    await tx.select({ id: module.id }).from(module).where(eq(module.id, "m1")).for("no key update");
    locked();
    await resumeReview;
    return decideKey({ db: tx, now: f.now }, admin, "release-race", verify);
  });
  await ready;
  const release = releaseUploadItems(f.db, "alice", "up-paper", f.now());
  const withdrawal = withdrawKeyEvidence(f.db, { uploadId: "up-paper" }, f.now());
  let waiting = 0;
  try {
    const waiters = sql<number>`(select count(*)::int from pg_stat_activity
      where datname = current_database() and wait_event_type = 'Lock')`;
    for (let retry = 0; retry < 200 && waiting < 2; retry += 1) {
      const [row] = await f.db.select({ count: waiters }).from(module).where(eq(module.id, "m1"));
      waiting = row?.count ?? 0;
      if (waiting < 2) await Bun.sleep(10);
    }
  } finally {
    resume();
  }
  const [decision, outcome] = await Promise.all([human, release, withdrawal]);
  expect(waiting).toBe(2);
  expect(decision).toEqual({ ok: true, value: { status: "verified" } });
  expect(outcome).toEqual({ removed: 0, withdrawn: 1, scrubbed: 1 });
  expect(await getKeyReviewItem(f.db, "release-race")).toBeNull();
  expect(await listKeyEvidence(f.db, "release-race")).toEqual([]);
}, 60000);
