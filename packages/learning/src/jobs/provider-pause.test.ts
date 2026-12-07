import { describe, expect, test } from "bun:test";
import type { CallInput, CallResult, RunRecord } from "@tutorio/ai";
import { creditEvent, enqueueJob, job, getUserJob, listJobEvents, user, type Db } from "@tutorio/db";
import { createTestDb } from "@tutorio/db/testing";
import { eq } from "drizzle-orm";
import { z } from "zod";
import { runAgent, type Env, type Scope } from "../env";
import { JOB_BUILD_MAP } from "../modules/env";
import type { LlmGateway } from "../types";
import { pausedFor, MAX_PAUSES, PAUSE_BASE_MS, PAUSE_MAX_MS } from "./provider-pause";
import { createJobRunner, type JobHandler } from "./runner";

const MIN = 60_000;
const KIND = JOB_BUILD_MAP; // a metered kind: it takes a credit hold when it starts

async function setup() {
  const db: Db = await createTestDb();
  await db.insert(user).values({ id: "alice", name: "Alice", email: "alice@example.com" });
  const clock = { t: Date.parse("2026-01-10T00:00:00Z") };
  const now = (): Date => new Date(clock.t);
  return { db, clock, now };
}

const Reply = z.object({ confidence: z.number() });

/** A handler that makes one real `runAgent` call against a gateway whose answer the test picks. */
function modelHandler(db: Db, now: () => Date, answer: () => CallResult<{ confidence: number }>, calls: { n: number }): JobHandler {
  const gateway: LlmGateway = {
    call: <T extends z.ZodType>(_input: CallInput<T>): Promise<CallResult<z.output<T>>> => {
      calls.n += 1;
      return Promise.resolve(answer() as CallResult<z.output<T>>);
    },
  };
  const env: Env = { db, gateway, now, newId: () => "trace", maxLlmCalls: 100, runs: undefined, defaultSlug: undefined, curriculum: () => Promise.resolve(null), forgetCurriculum: () => undefined, codeRunner: null, onGenerationStats: undefined };
  return async (job) => {
    const scope: Scope = { userId: "alice", sessionId: null, budgetExceeded: false };
    const out = await runAgent(env, scope, { tier: "standard", role: "examiner", system: "s", user: "u", schema: Reply, inputReference: `job:${job.id}` });
    return out === null ? { ok: false, code: "model_failed", retry: true } : { ok: true, result: { done: 1 } };
  };
}

const exhausted = (): CallResult<{ confidence: number }> => ({ ok: false, error: { code: "exhausted", message: "x" }, runs: [] });
const allFailed = (): CallResult<{ confidence: number }> => ({ ok: false, error: { code: "all_failed", message: "x" }, runs: [] });
const success = (): CallResult<{ confidence: number }> => {
  const run: RunRecord = { traceId: "trace", role: "examiner", tier: "standard", provider: "fake", model: "m", status: "succeeded", latencyMs: 1, tokensIn: 400, tokensOut: 100, costEstimate: 0 };
  return { ok: true, output: { confidence: 1 }, run };
};

describe("pause backoff", () => {
  test("5 minutes doubling to a 1 hour cap", () => {
    expect([1, 2, 3, 4, 5, 6, 40].map((n) => pausedFor(n))).toEqual([5 * MIN, 10 * MIN, 20 * MIN, 40 * MIN, 60 * MIN, 60 * MIN, 60 * MIN]);
    expect([PAUSE_BASE_MS, PAUSE_MAX_MS]).toEqual([5 * MIN, 60 * MIN]);
  });
});

describe("a job whose providers are out of quota or money (A-009)", () => {
  test("is re-queued with a growing delay, spends no attempt, releases its hold and shows a paused event; it resumes and finishes", async () => {
    const { db, clock, now } = await setup();
    const calls = { n: 0 };
    let answer = exhausted;
    const runner = createJobRunner({ db, now, handlers: { [KIND]: modelHandler(db, now, () => answer(), calls) } });
    const { id } = await enqueueJob(db, { kind: KIND, userId: "alice", maxAttempts: 2 }, now());
    const waits: number[] = [];
    for (let i = 0; i < 7; i++) {
      const r = await runner.tick({ limit: 1, budgetMs: 1000 });
      expect(r).toEqual({ ran: 1, failed: 0, swept: 0 }); // a pause is not a failure
      const row = await getUserJob(db, "alice", id);
      expect(row?.status).toBe("queued");
      expect(row?.lastError?.startsWith("provider_exhausted")).toBe(true);
      waits.push((row?.runAfter.getTime() ?? 0) - clock.t);
      clock.t = row?.runAfter.getTime() ?? clock.t;
    }
    expect(waits).toEqual([5, 10, 20, 40, 60, 60, 60].map((m) => m * MIN));
    expect(calls.n).toBe(7);

    // Seven pauses with two attempts allowed: nothing was spent, so a real failure still retries once.
    answer = allFailed;
    expect(await runner.tick({ limit: 1, budgetMs: 1000 })).toEqual({ ran: 1, failed: 1, swept: 0 });
    const afterFailure = await getUserJob(db, "alice", id);
    expect([afterFailure?.status, afterFailure?.lastError]).toEqual(["queued", "model_failed"]);

    // Each pause released its hold (the student is not charged while waiting) and the job took a new hold on resuming.
    const ledger = await db.select().from(creditEvent).where(eq(creditEvent.jobId, id));
    const kinds = (k: string) => ledger.filter((e) => e.kind === k).length;
    expect(kinds("hold")).toBe(8);
    expect(kinds("release")).toBe(7); // the eighth hold is kept for the retry
    expect(kinds("charge")).toBe(0);

    // The student sees counts only: how many times it paused and the wait in minutes.
    const events = (await listJobEvents(db, "alice", id)).filter((e) => e.stage === "provider");
    expect(events).toHaveLength(7);
    expect(events[0]).toMatchObject({ kind: "stage", stage: "provider", state: "paused", counts: { done: 1, total: 5 } });
    expect(events[4]?.counts).toEqual({ done: 5, total: 60 });

    // Money returns: the job runs, is charged for its calls and finishes with its hold settled.
    answer = success;
    clock.t = (afterFailure?.runAfter.getTime() ?? clock.t) + 1;
    expect(await runner.tick({ limit: 1, budgetMs: 1000 })).toEqual({ ran: 1, failed: 0, swept: 0 });
    expect((await getUserJob(db, "alice", id))?.status).toBe("succeeded");
    const settled = await db.select().from(creditEvent).where(eq(creditEvent.jobId, id));
    expect(settled.filter((e) => e.kind === "charge").length).toBeGreaterThan(0);
    expect(settled.filter((e) => e.kind === "release")).toHaveLength(8);
  });

  test("a transient failure in between starts the doubling over", async () => {
    const { db, clock, now } = await setup();
    const calls = { n: 0 };
    let answer = exhausted;
    const runner = createJobRunner({ db, now, handlers: { [KIND]: modelHandler(db, now, () => answer(), calls) } });
    const { id } = await enqueueJob(db, { kind: KIND, userId: "alice" }, now());
    const next = async () => {
      await runner.tick({ limit: 1, budgetMs: 1000 });
      const row = await getUserJob(db, "alice", id);
      const wait = (row?.runAfter.getTime() ?? 0) - clock.t;
      clock.t = row?.runAfter.getTime() ?? clock.t;
      return wait;
    };
    expect(await next()).toBe(5 * MIN);
    expect(await next()).toBe(10 * MIN);
    answer = allFailed;
    expect(await next()).toBe(1 * MIN); // the ordinary retry back-off
    answer = exhausted;
    expect(await next()).toBe(5 * MIN);
  });

  test("a job without a student pauses too, with no event and no credits", async () => {
    const { db, clock, now } = await setup();
    const calls = { n: 0 };
    const runner = createJobRunner({ db, now, handlers: { shared: modelHandler(db, now, exhausted, calls) } });
    const { id } = await enqueueJob(db, { kind: "shared" }, now());
    expect(await runner.tick({ limit: 1, budgetMs: 1000 })).toEqual({ ran: 1, failed: 0, swept: 0 });
    const [row] = await db.select().from(job).where(eq(job.id, id));
    expect([row?.status, (row?.runAfter.getTime() ?? 0) - clock.t]).toEqual(["queued", 5 * MIN]);
  });

  test("a job that finishes on its own fallbacks is not paused", async () => {
    const { db, now } = await setup();
    const calls = { n: 0 };
    const inner = modelHandler(db, now, exhausted, calls);
    const coping: JobHandler = async (job, ctx) => {
      await inner(job, ctx);
      return { ok: true, result: { fallback: true } };
    };
    const runner = createJobRunner({ db, now, handlers: { [KIND]: coping } });
    const { id } = await enqueueJob(db, { kind: KIND, userId: "alice" }, now());
    await runner.tick({ limit: 1, budgetMs: 1000 });
    expect((await getUserJob(db, "alice", id))?.status).toBe("succeeded");
  });

  test("after 24 pauses in a row the job fails with provider_exhausted, tells the student with counts only and releases its hold", async () => {
    const { db, clock, now } = await setup();
    const calls = { n: 0 };
    const runner = createJobRunner({ db, now, handlers: { [KIND]: modelHandler(db, now, exhausted, calls) } });
    const { id } = await enqueueJob(db, { kind: KIND, userId: "alice", maxAttempts: 2 }, now());
    for (let i = 0; i < MAX_PAUSES; i++) {
      expect(await runner.tick({ limit: 1, budgetMs: 1000 })).toEqual({ ran: 1, failed: 0, swept: 0 });
      const row = await getUserJob(db, "alice", id);
      expect(row?.status).toBe("queued");
      clock.t = row?.runAfter.getTime() ?? clock.t;
    }
    expect(await runner.tick({ limit: 1, budgetMs: 1000 })).toEqual({ ran: 1, failed: 1, swept: 0 });
    const row = await getUserJob(db, "alice", id);
    expect([row?.status, row?.lastError]).toEqual(["failed", "provider_exhausted"]);
    expect(calls.n).toBe(MAX_PAUSES + 1);

    const ledger = await db.select().from(creditEvent).where(eq(creditEvent.jobId, id));
    const kinds = (k: string) => ledger.filter((e) => e.kind === k).length;
    expect(kinds("hold")).toBe(MAX_PAUSES + 1);
    expect(kinds("release")).toBe(MAX_PAUSES + 1); // every hold, including the last, is released
    expect(kinds("charge")).toBe(0);

    const events = (await listJobEvents(db, "alice", id)).filter((e) => e.stage === "provider");
    expect(events).toHaveLength(MAX_PAUSES + 1);
    expect(events[MAX_PAUSES]).toMatchObject({ kind: "stage", stage: "provider", state: "failed", counts: { done: MAX_PAUSES, total: MAX_PAUSES } });

    // It is not queued again.
    clock.t += 24 * 60 * MIN;
    expect(await runner.tick({ limit: 1, budgetMs: 1000 })).toEqual({ ran: 0, failed: 0, swept: 0 });
  });

  test("a failure marked retry:false is not paused even when the provider was out of quota", async () => {
    const { db, now } = await setup();
    const calls = { n: 0 };
    const inner = modelHandler(db, now, exhausted, calls);
    const final: JobHandler = async (job, ctx) => {
      await inner(job, ctx);
      return { ok: false, code: "gave_up", retry: false };
    };
    const runner = createJobRunner({ db, now, handlers: { [KIND]: final } });
    const { id } = await enqueueJob(db, { kind: KIND, userId: "alice" }, now());
    expect(await runner.tick({ limit: 1, budgetMs: 1000 })).toEqual({ ran: 1, failed: 1, swept: 0 });
    const row = await getUserJob(db, "alice", id);
    expect([row?.status, row?.lastError]).toEqual(["failed", "gave_up"]);
  });
});
