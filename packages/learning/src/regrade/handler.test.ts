import { describe, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { recursionCurriculum } from "@tutorio/content";
import {
  attempt, attemptRegrade, claimJobs, enqueueJob, masteryEvent, masteryRecord, module, pastQuestion,
  listRegradeTargets, question, questionRegradeState, retiredQuestion, seedCurriculum, studentNotice, user,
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
    db, gateway: { call: async () => ({ ok: false, error: { code: "unavailable" } }) } as never,
    now, newId: () => crypto.randomUUID(), maxLlmCalls: 100, runs: undefined, defaultSlug: undefined,
    curriculum: async () => null, codeRunner: null, mathChecker: { check: async ({ expected, response }) => expected === response ? "equivalent" : "not_equivalent" },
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
  db, now, remainingBudgetMs: () => 60_000, enqueue: async () => ({ id: "", created: false }),
});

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
    await handler(continued!, context(f.db, f.now));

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
    const [continued] = await claimJobs(f.db, { kinds: [JOB_KEYS_REGRADE], limit: 1, now: T0, leaseMs: 300_000 });
    await handler(continued!, context(f.db, f.now));
    const [voided] = await f.db.select().from(attempt).where(eq(attempt.id, "attempt-q1"));
    const [audit] = await f.db.select().from(attemptRegrade).where(eq(attemptRegrade.attemptId, "attempt-q1"));
    expect(voided?.voidedAt).not.toBeNull();
    expect(audit).toMatchObject({ reason: "retired", toOutcome: null });
  });
});
