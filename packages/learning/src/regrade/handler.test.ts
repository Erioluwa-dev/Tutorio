import { describe, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { recursionCurriculum } from "@tutorio/content";
import {
  attempt, attemptRegrade, claimJobs, course, enqueueJob, job, learningSession, listRegradeTargets,
  lockKeyQuestionRowsTx, lockMasteryRecordsTx, lockPastQuestionModule, masteryEvent, masteryRecord, module, pastQuestion, question, questionRegradeState,
  recordStandaloneAttempt, retiredQuestion, seedCurriculum, studentNotice, user,
} from "@tutorio/db";
import { createTestDb } from "@tutorio/db/testing";
import { createRegradeHandler, JOB_KEYS_REGRADE } from "./handler";
import type { Env } from "../env";

const T0 = new Date("2026-07-01T00:00:00.000Z");
const at = (day: number) => new Date(T0.getTime() + day * 86_400_000);

async function fixture() {
  const db = await createTestDb();
  await seedCurriculum(db, recursionCurriculum);
  await db.insert(user).values({ id: "alice", name: "Alice", email: "alice@example.com" });
  await db.update(question).set({ expectedAnswer: "2", keyStatus: "verified", keyVersion: 1, verificationTier: "computed" }).where(eq(question.id, "fn-transfer-pricing-1"));
  await db.update(question).set({ verificationTier: "computed", keyVersion: 1 }).where(eq(question.id, "fn-return-1"));
  await db.insert(attempt).values([
    { id: "attempt-q1", questionId: "fn-transfer-pricing-1", userId: "alice", conceptId: "functions", response: "90", outcome: "correct", gradedBy: "deterministic", mode: "past_paper", createdAt: at(1) },
    { id: "attempt-q2", questionId: "fn-return-1", userId: "alice", conceptId: "functions", response: "5", outcome: "correct", gradedBy: "deterministic", mode: "past_paper", createdAt: at(2) },
  ]);
  await db.insert(masteryRecord).values({ id: "mr-alice-functions", userId: "alice", conceptId: "functions", state: "PROFICIENT", evidenceCount: 2, lastEvaluatedAt: at(2), nextReviewAt: null, regressedAt: null });
  const now = () => T0;
  const env: Env = {
    db, gateway: { call: () => Promise.resolve({ ok: false, error: { code: "unavailable" } }) } as never,
    now, newId: () => crypto.randomUUID(), maxLlmCalls: 100, runs: undefined, defaultSlug: undefined,
    curriculum: () => Promise.resolve(null), codeRunner: null, mathChecker: { check: ({ expected, response }) => Promise.resolve(expected === response ? "equivalent" : "not_equivalent") },
    onGenerationStats: undefined, forgetCurriculum: () => undefined,
  };
  return { db, now, env };
}

async function claim(db: Awaited<ReturnType<typeof createTestDb>>, questionId: string, keyVersion: number, retired = false) {
  const queued = await enqueueJob(db, { kind: JOB_KEYS_REGRADE, dedupeKey: questionId,
    payload: { questionId, keyVersion, retired, afterId: null } }, T0);
  const [row] = await claimJobs(db, { kinds: [JOB_KEYS_REGRADE], limit: 1, now: T0, leaseMs: 300_000 });
  if (!row || row.id !== queued.id) throw new Error("regrade job was not claimed");
  return row;
}

const context = (db: Awaited<ReturnType<typeof createTestDb>>, now: () => Date) => ({
  db, now, remainingBudgetMs: () => 60_000, enqueue: () => Promise.resolve({ id: "", created: false }),
});

const required = <T>(value: T | undefined, label: string): T => {
  if (value === undefined) throw new Error(`${label} was not available`);
  return value;
};

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => { resolve = done; });
  return { promise, resolve };
}

describe("E-009 re-grade handler", () => {
  test("sweep skips questions already queued so later targets are not starved", async () => {
    const f = await fixture();
    await enqueueJob(f.db, { kind: JOB_KEYS_REGRADE, dedupeKey: "fn-transfer-pricing-1" }, T0);
    const targets = await listRegradeTargets(f.db, 1);
    expect(targets).toEqual([{ questionId: "fn-return-1", keyVersion: 1, retired: false }]);
  });

  test("corrects outcomes, lowers mastery from replay, preserves originals, and creates one notice", async () => {
    const f = await fixture();
    const handler = createRegradeHandler({ db: f.db, env: f.env });
    const first = await claim(f.db, "fn-transfer-pricing-1", 1);
    const page = await handler(first, context(f.db, f.now));
    expect(page).toMatchObject({ ok: true, continueAfterMs: 0 });
    const [continued] = await claimJobs(f.db, { kinds: [JOB_KEYS_REGRADE], limit: 1, now: T0, leaseMs: 300_000 });
    expect(continued?.payload).toMatchObject({ afterId: "attempt-q1", keyVersion: 1 });
    await handler(required(continued, "continued job"), context(f.db, f.now));
    const beforeRerun = { events: await f.db.select().from(masteryEvent), notices: await f.db.select().from(studentNotice) };
    expect(await handler(required(continued, "continued job"), context(f.db, f.now))).toMatchObject({ ok: true, result: { already: true } });
    expect(await f.db.select().from(masteryEvent)).toEqual(beforeRerun.events);
    expect(await f.db.select().from(studentNotice)).toEqual(beforeRerun.notices);

    const [corrected] = await f.db.select().from(attempt).where(eq(attempt.id, "attempt-q1"));
    const [record] = await f.db.select().from(masteryRecord).where(eq(masteryRecord.id, "mr-alice-functions"));
    const events = await f.db.select().from(masteryEvent).where(eq(masteryEvent.userId, "alice"));
    const notices = await f.db.select().from(studentNotice).where(eq(studentNotice.userId, "alice"));
    expect([corrected?.outcome, corrected?.regradedOutcome]).toEqual(["correct", "incorrect"]);
    expect(record?.state).toBe("DEVELOPING");
    expect(events.at(-1)).toMatchObject({ fromState: "PROFICIENT", toState: "DEVELOPING", rule: "regrade.key_corrected" });
    expect(notices).toHaveLength(1);
    expect(notices[0]?.payload).toMatchObject({ question: "a question you attempted", changed: true, _version: 1,
      concepts: [{ name: "Functions and return values", from: "Proficient", to: "Developing" }] });
    expect(await f.db.select().from(questionRegradeState).where(eq(questionRegradeState.questionId, "fn-transfer-pricing-1"))).toHaveLength(1);
  });

  test("a retired canonical question voids historical evidence on its alias", async () => {
    const f = await fixture();
    await f.db.insert(module).values({ id: "m-e009", institution: "UNILAG", programme: "CS", level: 100, semester: "first", code: "CSC101", title: "Intro", topics: [], domain: "cs" });
    const paperRow = (questionId: string, number: string, aliasOf: string | null) => ({
      questionId, moduleId: "m-e009", sourceKind: "past_paper" as const, itemType: "exact_value" as const,
      keyClass: "closed" as const, number, fingerprint: questionId, simhash: "0", numberTokens: questionId, aliasOf,
    });
    await f.db.insert(pastQuestion).values([paperRow("fn-return-1", "1", null), paperRow("fn-transfer-pricing-1", "2", "fn-return-1")]);
    await f.db.insert(retiredQuestion).values({ questionId: "fn-return-1", retiredBy: "reviewer", retiredAt: T0 });
    const handler = createRegradeHandler({ db: f.db, env: f.env });
    const first = await claim(f.db, "fn-transfer-pricing-1", 1, true);
    await handler(first, context(f.db, f.now));
    const [continued] = await claimJobs(f.db, { kinds: [JOB_KEYS_REGRADE], limit: 1, now: at(60_000), leaseMs: 300_000 });
    await handler(required(continued, "continued job"), context(f.db, f.now));
    const [voided] = await f.db.select().from(attempt).where(eq(attempt.id, "attempt-q1"));
    const [audit] = await f.db.select().from(attemptRegrade).where(eq(attemptRegrade.attemptId, "attempt-q1"));
    expect(voided?.voidedAt).not.toBeNull();
    expect(audit).toMatchObject({ reason: "retired", toOutcome: null });
  });

  test("retirement between pages resets the cursor and voids evidence from the earlier page", async () => {
    const f = await fixture();
    await f.db.insert(module).values({ id: "m-e009", institution: "UNILAG", programme: "CS", level: 100, semester: "first", code: "CSC101", title: "Intro", topics: [], domain: "cs" });
    await f.db.insert(pastQuestion).values({ questionId: "fn-transfer-pricing-1", moduleId: "m-e009", sourceKind: "past_paper", itemType: "exact_value", keyClass: "closed", number: "1", fingerprint: "q1", simhash: "0", numberTokens: "q1" });
    await f.db.insert(attempt).values({ id: "attempt-q1b", questionId: "fn-transfer-pricing-1", userId: "alice", conceptId: "functions", response: "90", outcome: "correct", gradedBy: "deterministic", mode: "past_paper", createdAt: at(3) });
    const handler = createRegradeHandler({ db: f.db, env: f.env });
    const first = await claim(f.db, "fn-transfer-pricing-1", 1);
    let budgetChecks = 0;
    await handler(first, { ...context(f.db, f.now), remainingBudgetMs: () => ++budgetChecks === 1 ? 2_000 : 0 });
    const [continued] = await claimJobs(f.db, { kinds: [JOB_KEYS_REGRADE], limit: 1, now: at(60_000), leaseMs: 300_000 });
    expect(continued?.payload).toMatchObject({ afterId: "attempt-q1", retired: false });
    await f.db.insert(retiredQuestion).values({ questionId: "fn-transfer-pricing-1", retiredBy: "reviewer", retiredAt: T0 });
    await handler(required(continued, "continued job"), context(f.db, f.now));
    const [reset] = await claimJobs(f.db, { kinds: [JOB_KEYS_REGRADE], limit: 1, now: T0, leaseMs: 300_000 });
    expect(reset?.payload).toMatchObject({ afterId: "attempt-q1b", retired: true });
    await handler(required(reset, "reset job"), context(f.db, f.now));
    const [voided] = await f.db.select().from(attempt).where(eq(attempt.id, "attempt-q1"));
    const [voidedLater] = await f.db.select().from(attempt).where(eq(attempt.id, "attempt-q1b"));
    expect(voided?.voidedAt).not.toBeNull();
    expect(voidedLater?.voidedAt).not.toBeNull();
  });

  test("a stale claim writes neither attempt regrades nor finalized state", async () => {
    const f = await fixture();
    const first = await claim(f.db, "fn-transfer-pricing-1", 1);
    await f.db.update(job).set({ lockedUntil: at(-1) }).where(eq(job.id, first.id));
    const result = await createRegradeHandler({ db: f.db, env: f.env })(first, context(f.db, f.now));
    expect(result).toMatchObject({ ok: false, code: "stale_lease" });
    expect(await f.db.select().from(attemptRegrade)).toHaveLength(0);
    expect(await f.db.select().from(questionRegradeState).where(eq(questionRegradeState.questionId, "fn-transfer-pricing-1"))).toHaveLength(0);
  });

  test("retirement preserves INTRODUCED when a later lesson is recorded in session history", async () => {
    const f = await fixture();
    await f.db.delete(attempt).where(eq(attempt.id, "attempt-q2"));
    await f.db.insert(course).values({ id: "course-alice", userId: "alice", curriculumId: recursionCurriculum.id });
    await f.db.insert(learningSession).values({ id: "session-taught", userId: "alice", courseId: "course-alice", targetConceptId: "functions",
      state: "COMPLETED", sessionData: { ext: { taught: ["functions"] } } as never });
    await f.db.insert(retiredQuestion).values({ questionId: "fn-transfer-pricing-1", retiredBy: "reviewer", retiredAt: T0 });
    const handler = createRegradeHandler({ db: f.db, env: f.env });
    const first = await claim(f.db, "fn-transfer-pricing-1", 1, true);
    await handler(first, context(f.db, f.now));
    const [continued] = await claimJobs(f.db, { kinds: [JOB_KEYS_REGRADE], limit: 1, now: T0, leaseMs: 300_000 });
    await handler(required(continued, "continued job"), context(f.db, f.now));
    const [record] = await f.db.select().from(masteryRecord).where(eq(masteryRecord.id, "mr-alice-functions"));
    expect(record?.state).toBe("INTRODUCED");
  });

  test("regrades mastery groups independently across two students and two concepts", async () => {
    const f = await fixture();
    await f.db.insert(user).values({ id: "bob", name: "Bob", email: "bob@example.com" });
    await f.db.insert(attempt).values([
      { id: "attempt-bob-base", questionId: "fn-transfer-pricing-1", userId: "bob", conceptId: "base-case", response: "90", outcome: "correct", gradedBy: "deterministic", mode: "past_paper", createdAt: at(1) },
      { id: "attempt-alice-base", questionId: "fn-transfer-pricing-1", userId: "alice", conceptId: "base-case", response: "90", outcome: "correct", gradedBy: "deterministic", mode: "past_paper", createdAt: at(2) },
    ]);
    const handler = createRegradeHandler({ db: f.db, env: f.env });
    const first = await claim(f.db, "fn-transfer-pricing-1", 1);
    await handler(first, context(f.db, f.now));
    const [continued] = await claimJobs(f.db, { kinds: [JOB_KEYS_REGRADE], limit: 1, now: T0, leaseMs: 300_000 });
    await handler(required(continued, "continued job"), context(f.db, f.now));
    const records = await f.db.select().from(masteryRecord);
    const notices = await f.db.select().from(studentNotice);
    expect(records.filter((row) => row.userId === "alice").map(({ conceptId }) => conceptId).sort()).toEqual(["base-case", "functions"]);
    expect(records.find((row) => row.userId === "bob" && row.conceptId === "base-case")?.state).toBe("INTRODUCED");
    expect(notices.map(({ userId }) => userId).sort()).toEqual(["alice", "bob"]);
    expect(notices.every((row) => row.questionId === "fn-transfer-pricing-1")).toBe(true);
  });

  test("an unavailable Evaluator retries without advancing attempts or the cursor", async () => {
    const f = await fixture();
    await f.db.insert(module).values({ id: "m-e009", institution: "UNILAG", programme: "CS", level: 100, semester: "first", code: "CSC101", title: "Intro", topics: [], domain: "cs" });
    await f.db.insert(pastQuestion).values({ questionId: "fn-transfer-pricing-1", moduleId: "m-e009", sourceKind: "past_paper", itemType: "essay", keyClass: "open", number: "1", fingerprint: "q1", simhash: "0", numberTokens: "q1" });
    await f.db.update(question).set({ answerType: "free_text", keyStatus: "verified", rubric: {
      profile: "explain_concept", must_include: [{ id: "reason", description: "Explains the reason" }],
      common_mistakes: [], no_credit: [], partial_min: 0.5,
    } }).where(eq(question.id, "fn-transfer-pricing-1"));
    const first = await claim(f.db, "fn-transfer-pricing-1", 1);
    const result = await createRegradeHandler({ db: f.db, env: f.env })(first, context(f.db, f.now));
    expect(result).toMatchObject({ ok: false, code: "regrade_failed", retry: true });
    const [unchanged] = await f.db.select().from(attempt).where(eq(attempt.id, "attempt-q1"));
    const [stillClaimed] = await f.db.select().from(job).where(eq(job.id, first.id));
    expect(unchanged?.regradedOutcome).toBeNull();
    expect(await f.db.select().from(attemptRegrade).where(eq(attemptRegrade.attemptId, "attempt-q1"))).toHaveLength(0);
    expect(stillClaimed?.payload).toMatchObject({ afterId: null, keyVersion: 1 });
  });

  test.skipIf(!process.env["TEST_DATABASE_URL"])("question locks serialize a live attempt behind a regrade/key path", async () => {
    const f = await fixture();
    await f.db.insert(module).values({ id: "m-e009", institution: "UNILAG", programme: "CS", level: 100, semester: "first", code: "CSC101", title: "Intro", topics: [], domain: "cs" });
    await f.db.insert(pastQuestion).values({ questionId: "fn-transfer-pricing-1", moduleId: "m-e009", sourceKind: "past_paper", itemType: "exact_value", keyClass: "closed", number: "1", fingerprint: "q1", simhash: "0", numberTokens: "q1" });
    const held = deferred(); const release = deferred();
    const first = f.db.transaction(async (tx) => {
      await lockPastQuestionModule(tx, "fn-transfer-pricing-1");
      await lockKeyQuestionRowsTx(tx, ["fn-transfer-pricing-1"]);
      held.resolve(); await release.promise;
    });
    await held.promise;
    let finished = false;
    const live = recordStandaloneAttempt(f.db, "alice", { questionId: "fn-transfer-pricing-1", conceptId: "functions", response: "2", outcome: "correct", gradedBy: "deterministic", mode: "past_paper" }).then(() => { finished = true; });
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(finished).toBe(false);
    release.resolve(); await Promise.all([first, live]);
    expect(finished).toBe(true);
  });

  test.skipIf(!process.env["TEST_DATABASE_URL"])("concurrent first mastery locks create one row", async () => {
    const f = await fixture();
    await f.db.delete(masteryRecord).where(eq(masteryRecord.id, "mr-alice-functions"));
    const held = deferred(); const release = deferred();
    const first = f.db.transaction(async (tx) => { await lockMasteryRecordsTx(tx, "alice", ["functions"]); held.resolve(); await release.promise; });
    await held.promise;
    let finished = false;
    const second = f.db.transaction(async (tx) => { await lockMasteryRecordsTx(tx, "alice", ["functions"]); finished = true; });
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(finished).toBe(false);
    release.resolve(); await Promise.all([first, second]);
    expect(await f.db.select().from(masteryRecord).where(eq(masteryRecord.userId, "alice"))).toHaveLength(1);
  });
});
