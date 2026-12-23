import { describe, expect, test } from "bun:test";
import type { CallInput, CallResult, RunRecord, Tier } from "@tutorio/ai";
import { creditsFor } from "@tutorio/ai";
import { CREDIT_WINDOWS, nextAvailableAt } from "@tutorio/core";
import { cancelJob, creditEvent, enqueueJob, getUserJob, job, listCreditEvents, listJobEvents, recordCreditEvent, user, type Db } from "@tutorio/db";
import { createTestDb } from "@tutorio/db/testing";
import { eq } from "drizzle-orm";
import { z } from "zod";
import { runAgent, type Env, type Scope } from "../env";
import { JOB_KEYS_MARK_SCHEME, JOB_KEYS_RESOLVE } from "../keys/pipeline";
import { JOB_BUILD_COURSE } from "../course-job";
import { JOB_BUILD_FLASHCARDS } from "../flashcards";
import { JOB_BUILD_STUDY_PACK } from "../study-pack";
import { JOB_DROP_ANALYSE, JOB_DROP_NOTES } from "../drops/jobs";
import { JOB_BUILD_MAP, JOB_GENERATE_CONCEPT, JOB_MAP_CHUNKS } from "../modules/env";
import { JOB_LINK_MODULES } from "../modules/links";
import { JOB_EXTRACT_PAPER } from "../past-papers/env";
import { JOB_KEYS_REGRADE } from "../regrade/handler";
import { recordRuns } from "../run-telemetry";
import type { LlmGateway } from "../types";
import { JOB_CREDIT_ESTIMATE, STEP_DOWN_FRACTION, creditEstimateFor, limitedFor, startJobCredits, withJobCredits } from "./credits";
import { createJobRunner, type JobHandler } from "./runner";

const HOUR = 3_600_000;

async function setup() {
  const db: Db = await createTestDb();
  await db.insert(user).values({ id: "alice", name: "Alice", email: "alice@example.com" });
  const clock = { t: Date.parse("2026-01-10T00:00:00Z") };
  const now = (): Date => new Date(clock.t);
  return { db, clock, now };
}

const run = (tier: Tier, tokens: number): RunRecord => ({ traceId: "t", role: "examiner", tier, provider: "fake", model: "m", status: "succeeded", latencyMs: 1, tokensIn: tokens - 100, tokensOut: 100, costEstimate: 0 });

/** What a handler does when it spends: the same funnel every real model call goes through. */
const spend = (db: Db, ...records: RunRecord[]) => recordRuns(db, { sessionId: null, userId: "alice", traceId: "t" }, records);

const KIND = JOB_BUILD_MAP;
const estimate = creditEstimateFor(KIND) ?? 0;

const ledger = async (db: Db, now: Date) => (await listCreditEvents(db, "alice", now)).map((e) => ({ kind: e.kind, credits: e.credits }));

describe("credit estimates (A-008)", () => {
  test("one table, every estimate a whole number that fits the smallest window", () => {
    const smallest = Math.min(...CREDIT_WINDOWS.map((w) => w.limit));
    const kinds = [JOB_BUILD_MAP, JOB_GENERATE_CONCEPT, JOB_MAP_CHUNKS, JOB_EXTRACT_PAPER, JOB_KEYS_RESOLVE, JOB_KEYS_MARK_SCHEME, JOB_KEYS_REGRADE, JOB_LINK_MODULES, JOB_BUILD_COURSE, JOB_BUILD_FLASHCARDS, JOB_BUILD_STUDY_PACK, JOB_DROP_ANALYSE, JOB_DROP_NOTES];
    expect(Object.keys(JOB_CREDIT_ESTIMATE).sort()).toEqual([...kinds].sort());
    for (const [kind, credits] of Object.entries(JOB_CREDIT_ESTIMATE)) {
      expect(Number.isInteger(credits) && credits > 0 && credits <= smallest).toBe(true);
      expect(creditEstimateFor(kind)).toBe(credits);
    }
    expect(creditEstimateFor("not.a.kind")).toBeNull();
  });
});

describe("starting a job", () => {
  test("a job that does not fit is refused before any model call, with the shortfall and when credits free up", async () => {
    const { db, now } = await setup();
    // 7,000 spent six days ago and 500 four hours ago: the 5h and 7d windows are both short.
    const t = now();
    const old = await recordCreditEvent(db, "alice", { kind: "hold", credits: 7_000 }, new Date(t.getTime() - 6 * 24 * HOUR));
    const recent = await recordCreditEvent(db, "alice", { kind: "hold", credits: 500 }, new Date(t.getTime() - 4 * HOUR));
    expect([old, recent].includes(null)).toBe(false);
    let calls = 0;
    const handler: JobHandler = () => {
      calls++;
      return Promise.resolve({ ok: true });
    };
    const runner = createJobRunner({ db, now, handlers: { [KIND]: handler } });
    const { id } = await enqueueJob(db, { kind: KIND, userId: "alice" }, t);
    await runner.tick({ limit: 5, budgetMs: 1_000 });
    expect(calls).toBe(0);
    expect(await getUserJob(db, "alice", id)).toMatchObject({ status: "failed", lastError: "credits_limited" });
    expect((await ledger(db, t)).length).toBe(2); // no hold was written for the refused job

    const limited = await limitedFor(db, "alice", KIND, t);
    const events = await listCreditEvents(db, "alice", t);
    const expectedAt = nextAvailableAt(events, t, estimate);
    expect(limited.ok).toBe(false);
    if (limited.ok) throw new Error("expected a refusal");
    expect(limited.nextAvailableAt).toEqual(expectedAt);
    // The 5h window frees up in an hour, but the 7d window stays short for a day: the answer is the later time.
    expect(limited.nextAvailableAt?.getTime()).toBe(t.getTime() + 24 * HOUR);
    expect(limited.shortfall).toBe(estimate); // the 7d window has nothing left at all
  });

  test("a refused job writes one credits event with the shortfall as counts only, and stays failed", async () => {
    const { db, now } = await setup();
    const t = now();
    await recordCreditEvent(db, "alice", { kind: "hold", credits: 600 }, new Date(t.getTime() - HOUR));
    const runner = createJobRunner({ db, now, handlers: { [KIND]: () => Promise.resolve({ ok: true }) } });
    const { id } = await enqueueJob(db, { kind: KIND, userId: "alice" }, t);
    await runner.tick({ limit: 5, budgetMs: 1_000 });
    expect(await getUserJob(db, "alice", id)).toMatchObject({ status: "failed", lastError: "credits_limited" });
    const events = await listJobEvents(db, "alice", id);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ stage: "credits", state: "failed", kind: "stage", counts: { done: 0, total: estimate } });
  });

  test("a database error while taking the hold fails that job with a retryable code and the batch carries on", async () => {
    const { db, now } = await setup();
    // The claim is the first transaction; the first credit check is the second, and it fails once.
    let transactions = 0;
    const flaky: Db = new Proxy(db, {
      get(target, prop, receiver) {
        if (prop === "transaction" && ++transactions === 2) {
          return () => Promise.reject(new Error("connection lost"));
        }
        const value: unknown = Reflect.get(target, prop, receiver);
        return value;
      },
    });
    const ran: string[] = [];
    const handler: JobHandler = (row) => {
      ran.push(row.id);
      return Promise.resolve({ ok: true });
    };
    const runner = createJobRunner({ db: flaky, now, handlers: { [KIND]: handler } });
    const first = await enqueueJob(db, { kind: KIND, userId: "alice", dedupeKey: "a" }, now());
    const second = await enqueueJob(db, { kind: KIND, userId: "alice", dedupeKey: "b" }, now());
    const out = await runner.tick({ limit: 5, budgetMs: 1_000 });
    expect(out.ran).toBe(2);
    expect(ran).toHaveLength(1);
    const rows = [await getUserJob(db, "alice", first.id), await getUserJob(db, "alice", second.id)];
    const hit = rows.find((r) => r?.lastError === "credits_unavailable");
    expect(hit).toMatchObject({ status: "queued" });
    expect(rows.filter((r) => r?.status === "succeeded")).toHaveLength(1);
  });

  test("two starts for one student that fit only once: one hold, one refusal", async () => {
    const { db, now } = await setup();
    // Leave room for exactly one hold in the 5-hour window (600).
    await recordCreditEvent(db, "alice", { kind: "hold", credits: 600 - estimate - 10 }, new Date(now().getTime() - HOUR));
    const a = await enqueueJob(db, { kind: KIND, userId: "alice", dedupeKey: "a" }, now());
    const b = await enqueueJob(db, { kind: KIND, userId: "alice", dedupeKey: "b" }, now());
    const rows = [await getUserJob(db, "alice", a.id), await getUserJob(db, "alice", b.id)];
    if (rows[0] === null || rows[1] === null || rows[0] === undefined || rows[1] === undefined) throw new Error("no job");
    const [x, y] = await Promise.all([startJobCredits(db, rows[0], now()), startJobCredits(db, rows[1], now())]);
    expect([x.ok, y.ok].sort()).toEqual([false, true]);
    const holds = (await listCreditEvents(db, "alice", now())).filter((e) => e.kind === "hold" && e.jobId !== null);
    expect(holds).toHaveLength(1);
  });

  test("a job that fits holds its estimate against the job id", async () => {
    const { db, now } = await setup();
    const { id } = await enqueueJob(db, { kind: KIND, userId: "alice" }, now());
    const row = await getUserJob(db, "alice", id);
    if (row === null) throw new Error("no job");
    const started = await startJobCredits(db, row, now());
    expect(started.ok).toBe(true);
    const [hold] = await db.select().from(creditEvent).where(eq(creditEvent.jobId, id));
    expect(hold).toMatchObject({ kind: "hold", credits: estimate, userId: "alice" });
  });
});

describe("finishing a job", () => {
  test("charges what each call used (summed per call) and releases the rest, once", async () => {
    const { db, now } = await setup();
    const handler: JobHandler = async () => {
      await spend(db, run("standard", 1_000), run("reasoning", 500));
      return { ok: true };
    };
    const runner = createJobRunner({ db, now, handlers: { [KIND]: handler } });
    await enqueueJob(db, { kind: KIND, userId: "alice" }, now());
    await runner.tick({ limit: 5, budgetMs: 1_000 });
    await runner.tick({ limit: 5, budgetMs: 1_000 }); // a second tick must not settle again
    const used = creditsFor("standard", 1_000) + creditsFor("reasoning", 500);
    expect(await ledger(db, now())).toEqual([
      { kind: "hold", credits: estimate },
      { kind: "charge", credits: used },
      { kind: "release", credits: estimate - used },
    ]);
  });

  test("a job that retries is held once, charged for every attempt, and released once at the end", async () => {
    const { db, clock, now } = await setup();
    let attempt = 0;
    const handler: JobHandler = async () => {
      attempt++;
      await spend(db, run("standard", 1_000));
      return attempt === 1 ? { ok: false, code: "flaky", retry: true } : { ok: true };
    };
    const runner = createJobRunner({ db, now, handlers: { [KIND]: handler } });
    await enqueueJob(db, { kind: KIND, userId: "alice" }, now());
    await runner.tick({ limit: 5, budgetMs: 1_000 });
    expect((await ledger(db, now())).map((e) => e.kind)).toEqual(["hold", "charge"]); // not released while it may run again
    clock.t += HOUR;
    await runner.tick({ limit: 5, budgetMs: 1_000 });
    const each = creditsFor("standard", 1_000);
    expect(await ledger(db, now())).toEqual([
      { kind: "hold", credits: estimate },
      { kind: "charge", credits: each },
      { kind: "charge", credits: each },
      { kind: "release", credits: estimate - 2 * each },
    ]);
  });

  test("a job that fails for good is charged and released", async () => {
    const { db, now } = await setup();
    const handler: JobHandler = async () => {
      await spend(db, run("fast", 2_000));
      return { ok: false, code: "bad", retry: false };
    };
    const runner = createJobRunner({ db, now, handlers: { [KIND]: handler } });
    await enqueueJob(db, { kind: KIND, userId: "alice" }, now());
    await runner.tick({ limit: 5, budgetMs: 1_000 });
    expect(await ledger(db, now())).toEqual([
      { kind: "hold", credits: estimate },
      { kind: "charge", credits: 2 },
      { kind: "release", credits: estimate - 2 },
    ]);
  });

  test("a cancelled job and a job whose lease ran out are released on the next tick", async () => {
    const { db, now } = await setup();
    const runner = createJobRunner({ db, now, handlers: { [KIND]: () => Promise.resolve({ ok: true }) } });
    for (const end of ["cancel", "timeout"] as const) {
      const { id } = await enqueueJob(db, { kind: "other", userId: "alice" }, now());
      const row = await getUserJob(db, "alice", id);
      if (row === null) throw new Error("no job");
      const started = await startJobCredits(db, { ...row, kind: KIND }, now());
      expect(started.ok).toBe(true);
      if (end === "cancel") await cancelJob(db, id, now());
      else await db.update(job).set({ status: "failed", lastError: "lease_expired" }).where(eq(job.id, id));
    }
    await runner.tick({ limit: 5, budgetMs: 1_000 });
    await runner.tick({ limit: 5, budgetMs: 1_000 });
    const kinds = (await ledger(db, now())).map((e) => e.kind).sort();
    expect(kinds).toEqual(["hold", "hold", "release", "release"]);
  });

  test("shared work with no student owner is not metered", async () => {
    const { db, now } = await setup();
    const runner = createJobRunner({ db, now, handlers: { [KIND]: () => Promise.resolve({ ok: true }) } });
    await enqueueJob(db, { kind: KIND }, now());
    await runner.tick({ limit: 5, budgetMs: 1_000 });
    expect(await ledger(db, now())).toEqual([]);
  });
});

const Reply = z.object({ confidence: z.number() });

async function harness(holdCredits: number | null) {
  const { db, now } = await setup();
  const tiers: Tier[] = [];
  const gateway: LlmGateway = {
    call: <T extends z.ZodType>(input: CallInput<T>): Promise<CallResult<z.output<T>>> => {
      tiers.push(input.tier);
      const output = input.schema.parse({ confidence: 1 });
      return Promise.resolve({ ok: true, output, run: { ...run(input.tier, 1_000), traceId: input.traceId, role: input.role } });
    },
  };
  const env: Env = { db, gateway, now, newId: () => "trace", maxLlmCalls: 100, runs: undefined, defaultSlug: undefined, curriculum: () => Promise.resolve(null), forgetCurriculum: () => undefined, codeRunner: null, onGenerationStats: undefined };
  const scope: Scope = { userId: "alice", sessionId: null, budgetExceeded: false, spend: { tokens: 0, calls: 0, maxTokens: 1_000_000, maxCalls: 100 } };
  const ask = (tier: Tier) => runAgent(env, scope, { tier, role: "examiner", system: "s", user: "u", schema: Reply, inputReference: "t:1" });
  if (holdCredits === null) return { db, now, tiers, scope, ask, within: <T>(fn: () => Promise<T>) => fn() };
  const { id } = await enqueueJob(db, { kind: KIND, userId: "alice" }, now());
  const holdId = await recordCreditEvent(db, "alice", { kind: "hold", credits: holdCredits, jobId: id }, now());
  if (holdId === null) throw new Error("no hold");
  return { db, now, tiers, scope, ask, within: <T>(fn: () => Promise<T>) => withJobCredits({ db, userId: "alice", holdId, hold: holdCredits, charged: 0, now }, fn) };
}

describe("running low on credits", () => {
  test("reasoning steps down to standard once the remainder is under the threshold, then the work stops cleanly", async () => {
    const h = await harness(100);
    await h.within(async () => {
      expect(await h.ask("reasoning")).not.toBeNull(); // 100 left: stays on reasoning, costs 12
      // Spend down to just under the threshold.
      await spend(h.db, run("fast", Math.floor(100 * (1 - STEP_DOWN_FRACTION) * 1_000)));
      expect(await h.ask("reasoning")).not.toBeNull(); // now under the threshold: answered on standard
      await spend(h.db, run("fast", 1_000_000)); // everything is gone
      expect(await h.ask("reasoning")).toBeNull(); // stops, makes no call
      expect(h.scope.budgetExceeded).toBe(true);
    });
    expect(h.tiers).toEqual(["reasoning", "standard"]);
  });

  test("verifier calls are never stepped down", async () => {
    const h = await harness(100);
    await h.within(async () => {
      await spend(h.db, run("fast", 95_000)); // 5 credits left: far under the threshold
      expect(await h.ask("verifier")).not.toBeNull(); // 4 credits: affordable, and still the verifier
      expect(await h.ask("verifier")).toBeNull(); // cannot afford another: stops, never silently moves to another tier
    });
    expect(h.tiers).toEqual(["verifier"]);
  });

  test("with no job around (Dev Mode, sessions) nothing is stepped down or refused", async () => {
    const h = await harness(null);
    expect(await h.ask("reasoning")).not.toBeNull();
    expect(h.tiers).toEqual(["reasoning"]);
    expect(await ledger(h.db, h.now())).toEqual([]);
  });
});
