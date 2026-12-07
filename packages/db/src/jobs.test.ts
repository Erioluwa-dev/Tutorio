import { describe, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { cancelJob, checkpointAndContinueJobTx, claimJobs, claimSweep, completeJob, enqueueJob, failJob, getLatestJob, getLiveJob, getUserJob, job, pauseJob, user, type Db } from "./index";
import { createTestDb } from "./testing";

const T0 = new Date("2026-01-01T00:00:00Z");
const at = (ms: number): Date => new Date(T0.getTime() + ms);

async function setup(): Promise<Db> {
  const db = await createTestDb();
  await db.insert(user).values([
    { id: "alice", name: "Alice", email: "alice@example.com" },
    { id: "bob", name: "Bob", email: "bob@example.com" },
  ]);
  return db;
}

describe("job queue", () => {
  test("a dedupe key returns the live job; a finished job frees the key", async () => {
    const db = await setup();
    const a = await enqueueJob(db, { kind: "k", dedupeKey: "x" }, T0);
    const b = await enqueueJob(db, { kind: "k", dedupeKey: "x" }, T0);
    expect(a.created).toBe(true);
    expect(b).toEqual({ id: a.id, created: false });
    // Another kind with the same key is a different job; no key means no dedupe.
    expect((await enqueueJob(db, { kind: "other", dedupeKey: "x" }, T0)).created).toBe(true);
    expect((await enqueueJob(db, { kind: "k" }, T0)).created).toBe(true);
    expect((await enqueueJob(db, { kind: "k" }, T0)).created).toBe(true);

    const [claimed] = await claimJobs(db, { kinds: ["k"], limit: 1, now: T0, leaseMs: 1000 });
    expect(claimed?.id).toBe(a.id);
    await completeJob(db, a.id, { n: 1 }, at(10));
    expect(await getLiveJob(db, "k", "x")).toBeNull();
    const again = await enqueueJob(db, { kind: "k", dedupeKey: "x" }, at(20));
    expect(again.created).toBe(true);
    expect((await getLatestJob(db, "k", "x"))?.id).toBe(again.id);
  });

  test("two concurrent claimers never take the same job", async () => {
    const db = await setup();
    for (let i = 0; i < 6; i++) await enqueueJob(db, { kind: "k", dedupeKey: `d${String(i)}` }, T0);
    const batches = await Promise.all([1, 2, 3, 4].map(() => claimJobs(db, { kinds: ["k"], limit: 3, now: T0, leaseMs: 60_000 })));
    const ids = batches.flat().map((j) => j.id);
    expect(ids).toHaveLength(6);
    expect(new Set(ids).size).toBe(6);
    expect(batches.flat().every((j) => j.status === "running" && j.attempts === 1)).toBe(true);
  });

  test("only due jobs of the asked kinds are claimed, oldest first", async () => {
    const db = await setup();
    const later = await enqueueJob(db, { kind: "k", runAfter: at(5000) }, T0);
    const first = await enqueueJob(db, { kind: "k" }, T0);
    await enqueueJob(db, { kind: "other" }, T0);
    const got = await claimJobs(db, { kinds: ["k"], limit: 10, now: T0, leaseMs: 60_000 });
    expect(got.map((j) => j.id)).toEqual([first.id]);
    expect((await claimJobs(db, { kinds: ["k"], limit: 10, now: at(5000), leaseMs: 1000 })).map((j) => j.id)).toEqual([later.id]);
  });

  test("an expired lease is reclaimed, and a job out of attempts fails instead", async () => {
    const db = await setup();
    const { id } = await enqueueJob(db, { kind: "k", maxAttempts: 2, userId: "alice" }, T0);
    expect(await claimJobs(db, { kinds: ["k"], limit: 1, now: T0, leaseMs: 1000 })).toHaveLength(1);
    // Lease still held: nobody else gets it.
    expect(await claimJobs(db, { kinds: ["k"], limit: 1, now: at(500), leaseMs: 1000 })).toHaveLength(0);
    const second = await claimJobs(db, { kinds: ["k"], limit: 1, now: at(1500), leaseMs: 1000 });
    expect(second.map((j) => [j.id, j.attempts])).toEqual([[id, 2]]);
    await failJob(db, id, "expired_worker", at(1600), 0, 1);
    await completeJob(db, id, { expired: true }, at(1700), 1);
    expect(await getUserJob(db, "alice", id)).toMatchObject({ status: "running", attempts: 2, result: null });
    // Dies again with both attempts used.
    expect(await claimJobs(db, { kinds: ["k"], limit: 1, now: at(3000), leaseMs: 1000 })).toHaveLength(0);
    const [row] = await db.select().from(job).where(eq(job.id, id));
    expect(row?.status).toBe("failed");
    expect(row?.lastError).toBe("lease_expired");
  });

  test("failJob retries after a delay or fails for good; only running jobs change", async () => {
    const db = await setup();
    const { id } = await enqueueJob(db, { kind: "k", userId: "alice" }, T0);
    await failJob(db, id, "ignored", T0, null); // not running yet
    expect((await getUserJob(db, "alice", id))?.status).toBe("queued");
    await claimJobs(db, { kinds: ["k"], limit: 1, now: T0, leaseMs: 1000 });
    await failJob(db, id, "boom", T0, 60_000);
    const queued = await getUserJob(db, "alice", id);
    expect([queued?.status, queued?.lastError, queued?.runAfter.toISOString()]).toEqual(["queued", "boom", at(60_000).toISOString()]);
    expect(await claimJobs(db, { kinds: ["k"], limit: 1, now: at(59_000), leaseMs: 1000 })).toHaveLength(0);
    await claimJobs(db, { kinds: ["k"], limit: 1, now: at(60_000), leaseMs: 1000 });
    await failJob(db, id, "boom2", at(60_000), null);
    expect((await getUserJob(db, "alice", id))?.status).toBe("failed");
    // A failed job leaves the dedupe slot free, and cancelling a live job works.
    const next = await enqueueJob(db, { kind: "k", dedupeKey: "z" }, T0);
    await cancelJob(db, next.id, T0);
    expect((await enqueueJob(db, { kind: "k", dedupeKey: "z" }, T0)).created).toBe(true);
  });

  test("pauseJob re-queues a running job after a delay without spending an attempt", async () => {
    const db = await setup();
    const { id } = await enqueueJob(db, { kind: "k", userId: "alice", maxAttempts: 2 }, T0);
    const [claim] = await claimJobs(db, { kinds: ["k"], limit: 1, now: T0, leaseMs: 1000 });
    expect(claim?.attempts).toBe(1);
    await pauseJob(db, id, "provider_exhausted.1", T0, 300_000, 1);
    const paused = await getUserJob(db, "alice", id);
    expect([paused?.status, paused?.lastError, paused?.runAfter.toISOString()]).toEqual(["queued", "provider_exhausted.1", at(300_000).toISOString()]);
    expect(await claimJobs(db, { kinds: ["k"], limit: 1, now: at(299_000), leaseMs: 1000 })).toHaveLength(0);
    // Pausing again and again never uses up the two attempts: the job still has both left when it finally runs.
    for (let i = 0; i < 3; i++) {
      const [again] = await claimJobs(db, { kinds: ["k"], limit: 1, now: at(300_000 * (i + 1)), leaseMs: 1000 });
      await pauseJob(db, id, "provider_exhausted", at(300_000 * (i + 1)), 1000, again?.attempts);
    }
    const last = await claimJobs(db, { kinds: ["k"], limit: 1, now: at(2_000_000), leaseMs: 1000 });
    expect(last).toHaveLength(1);
    await failJob(db, id, "boom", at(2_000_000), 0, last[0]?.attempts);
    const retried = await claimJobs(db, { kinds: ["k"], limit: 1, now: at(2_000_000), leaseMs: 1000 });
    expect(retried).toHaveLength(1); // a real failure still has an attempt left
    // A job that is not running is left alone.
    await pauseJob(db, id, "x", at(2_000_000), 1, 99);
    expect((await getUserJob(db, "alice", id))?.status).toBe("running");
  });

  test("successful cursor pages preserve the retry budget and checkpoint before a later failure", async () => {
    const db = await setup();
    const { id } = await enqueueJob(db, { kind: "cursor", maxAttempts: 3 }, T0);
    const now = T0;
    for (let page = 1; page <= 4; page++) {
      const [claim] = await claimJobs(db, { kinds: ["cursor"], limit: 1, now, leaseMs: 1000 });
      if (claim === undefined) throw new Error("continued job was not claimable");
      await db.transaction((tx) => checkpointAndContinueJobTx(tx, { id, attempts: claim.attempts }, { afterId: `a${String(page)}` }, now, 0));
    }
    const [lastClaim] = await claimJobs(db, { kinds: ["cursor"], limit: 1, now, leaseMs: 1000 });
    if (lastClaim === undefined) throw new Error("job was not claimable after its successful pages");
    expect(lastClaim.attempts).toBe(5);
    expect(lastClaim.payload).toEqual({ afterId: "a4" });
    await failJob(db, id, "evaluator_failed", now, 0, lastClaim.attempts);
    const retry = await claimJobs(db, { kinds: ["cursor"], limit: 1, now, leaseMs: 1000 });
    expect(retry.map((row) => [row.attempts, row.payload])).toEqual([[6, { afterId: "a4" }]]);
  });

  test("a student reads only their own job", async () => {
    const db = await setup();
    const { id } = await enqueueJob(db, { kind: "k", userId: "alice" }, T0);
    expect(await getUserJob(db, "bob", id)).toBeNull();
    expect((await getUserJob(db, "alice", id))?.id).toBe(id);
  });

  test("a sweep is claimed by one caller per interval", async () => {
    const db = await setup();
    const results = await Promise.all([1, 2, 3].map(() => claimSweep(db, "s", 60_000, T0)));
    expect(results.filter(Boolean)).toHaveLength(1);
    expect(await claimSweep(db, "s", 60_000, at(30_000))).toBe(false);
    expect(await claimSweep(db, "s", 60_000, at(60_000))).toBe(true);
  });
});
