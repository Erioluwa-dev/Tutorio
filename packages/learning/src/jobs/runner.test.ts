import { describe, expect, test } from "bun:test";
import { claimJobs, enqueueJob, getUserJob, job, user, type Db } from "@tutorio/db";
import { createTestDb } from "@tutorio/db/testing";
import { eq } from "drizzle-orm";
import { backoffFor, createJobRunner, type JobHandler, type JobSweep } from "./runner";

async function setup() {
  const db: Db = await createTestDb();
  await db.insert(user).values({ id: "alice", name: "Alice", email: "alice@example.com" });
  const clock = { t: Date.parse("2026-01-01T00:00:00Z") };
  const now = (): Date => new Date(clock.t);
  return { db, clock, now };
}
const state = async (db: Db, id: string) => (await getUserJob(db, "alice", id))!; // eslint-disable-line @typescript-eslint/no-non-null-assertion

describe("job runner", () => {
  test("runs due jobs, stores the result, and leaves other kinds alone", async () => {
    const { db, now } = await setup();
    const ok: JobHandler = () => Promise.resolve({ ok: true, result: { n: 2 } });
    const runner = createJobRunner({ db, now, handlers: { a: ok } });
    const a = await enqueueJob(db, { kind: "a", userId: "alice" }, now());
    const other = await enqueueJob(db, { kind: "unregistered", userId: "alice" }, now());
    expect(await runner.tick({ limit: 10, budgetMs: 1000 })).toEqual({ ran: 1, failed: 0, swept: 0 });
    expect(await state(db, a.id)).toMatchObject({ status: "succeeded", result: { n: 2 } });
    expect((await state(db, other.id)).status).toBe("queued");
  });

  test("a throwing job is retried with backoff 1 min, 10 min, 1 h, then failed", async () => {
    const { db, clock, now } = await setup();
    let calls = 0;
    const boom: JobHandler = () => {
      calls++;
      throw new Error("secret content in a message");
    };
    const runner = createJobRunner({ db, now, handlers: { boom } });
    const { id } = await enqueueJob(db, { kind: "boom", userId: "alice", maxAttempts: 4 }, now());
    const waits: number[] = [];
    for (let i = 0; i < 4; i++) {
      const r = await runner.tick({ limit: 1, budgetMs: 1000 });
      expect(r).toEqual({ ran: 1, failed: 1, swept: 0 });
      const row = await state(db, id);
      if (row.status === "queued") {
        waits.push(row.runAfter.getTime() - clock.t);
        // Not due yet: another tick does nothing.
        expect((await runner.tick({ limit: 1, budgetMs: 1000 })).ran).toBe(0);
        clock.t = row.runAfter.getTime();
      }
    }
    expect(waits).toEqual([60_000, 600_000, 3_600_000]);
    const last = await state(db, id);
    expect(last).toMatchObject({ status: "failed", attempts: 4, lastError: "handler_threw" });
    expect(JSON.stringify(last)).not.toContain("secret");
    expect(calls).toBe(4);
    expect([1, 2, 3, 9].map(backoffFor)).toEqual([60_000, 600_000, 3_600_000, 3_600_000]);
  });

  test("a non-retry failure and the attempts cap both end the job", async () => {
    const { db, now } = await setup();
    const no: JobHandler = () => Promise.resolve({ ok: false, code: "nope", retry: false });
    const yes: JobHandler = () => Promise.resolve({ ok: false, code: "later", retry: true, retryInMs: 5000 });
    const runner = createJobRunner({ db, now, handlers: { no, yes } });
    const a = await enqueueJob(db, { kind: "no", userId: "alice" }, now());
    const b = await enqueueJob(db, { kind: "yes", userId: "alice", maxAttempts: 1 }, now());
    await runner.tick({ limit: 10, budgetMs: 1000 });
    expect(await state(db, a.id)).toMatchObject({ status: "failed", lastError: "nope" });
    expect(await state(db, b.id)).toMatchObject({ status: "failed", lastError: "later" });
  });

  test("a job whose lease expired is reclaimed and run", async () => {
    const { db, clock, now } = await setup();
    const { id } = await enqueueJob(db, { kind: "a", userId: "alice" }, now());
    // A runner that claimed it and died.
    await claimJobs(db, { kinds: ["a"], limit: 1, now: now(), leaseMs: 1000 });
    const runner = createJobRunner({ db, now, handlers: { a: () => Promise.resolve({ ok: true }) }, leaseMs: 1000 });
    expect((await runner.tick({ limit: 5, budgetMs: 1000 })).ran).toBe(0);
    clock.t += 1500;
    expect((await runner.tick({ limit: 5, budgetMs: 1000 })).ran).toBe(1);
    expect(await state(db, id)).toMatchObject({ status: "succeeded", attempts: 2 });
  });

  test("sweeps run once per interval and may enqueue work", async () => {
    const { db, clock, now } = await setup();
    let runs = 0;
    const sweep: JobSweep = {
      name: "s",
      everyMs: 60_000,
      run: async (ctx) => {
        runs++;
        await ctx.enqueue({ kind: "a" });
        return 1;
      },
    };
    const runner = createJobRunner({ db, now, handlers: { a: () => Promise.resolve({ ok: true }) }, sweeps: [sweep] });
    expect(await runner.tick({ limit: 5, budgetMs: 1000 })).toEqual({ ran: 1, failed: 0, swept: 1 });
    expect((await runner.tick({ limit: 5, budgetMs: 1000 })).swept).toBe(0);
    clock.t += 60_000;
    expect((await runner.tick({ limit: 5, budgetMs: 1000 })).swept).toBe(1);
    expect(runs).toBe(2);
    expect(await db.select().from(job).where(eq(job.kind, "a"))).toHaveLength(2);
  });

  test("a sweep that throws does not stop the tick", async () => {
    const { db, now } = await setup();
    const sweep: JobSweep = { name: "bad", everyMs: 1000, run: () => Promise.reject(new Error("x")) };
    const runner = createJobRunner({ db, now, handlers: { a: () => Promise.resolve({ ok: true }) }, sweeps: [sweep] });
    await enqueueJob(db, { kind: "a" }, now());
    expect(await runner.tick({ limit: 5, budgetMs: 1000 })).toEqual({ ran: 1, failed: 0, swept: 0 });
  });

  test("the budget stops new jobs from starting", async () => {
    const { db, clock, now } = await setup();
    const slow: JobHandler = () => {
      clock.t += 9_000;
      return Promise.resolve({ ok: true });
    };
    const runner = createJobRunner({ db, now, handlers: { slow } });
    for (let i = 0; i < 12; i++) await enqueueJob(db, { kind: "slow" }, now());
    // Batches of 5 run together and each job moves the clock 9 s: 45 s after the first batch, 90 s after the second (over budget).
    expect((await runner.tick({ limit: 50, budgetMs: 50_000 })).ran).toBe(10);
  });
});
