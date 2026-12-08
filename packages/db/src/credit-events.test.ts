import { describe, expect, test } from "bun:test";
import { canSpendCredits, creditEvent, enqueueJob, getCreditWindows, job, listCreditEvents, recordCreditEvent, user, withUserCreditLock, type Db, type NewCreditEvent } from "./index";
import { createTestDb } from "./testing";
import { eq } from "drizzle-orm";
import { CREDIT_WINDOWS } from "@tutorio/core";

const HOUR = 3_600_000;
const NOW = new Date("2026-03-10T12:00:00Z");
const ago = (ms: number) => new Date(NOW.getTime() - ms);

async function setup(): Promise<{ db: Db; jobId: string; bobJobId: string }> {
  const db = await createTestDb();
  await db.insert(user).values([
    { id: "alice", name: "Alice", email: "alice@example.com" },
    { id: "bob", name: "Bob", email: "bob@example.com" },
  ]);
  const { id } = await enqueueJob(db, { kind: "k", userId: "alice" }, ago(10 * HOUR));
  const bob = await enqueueJob(db, { kind: "k", userId: "bob" }, ago(10 * HOUR));
  return { db, jobId: id, bobJobId: bob.id };
}

async function refused(run: () => PromiseLike<unknown>): Promise<void> {
  let error: unknown = null;
  try {
    await run();
  } catch (e) {
    error = e;
  }
  expect(error).toBeInstanceOf(Error);
}

/** Records an entry that must be accepted and returns its id. */
async function put(db: Db, userId: string, entry: NewCreditEvent, at: Date): Promise<number> {
  const id = await recordCreditEvent(db, userId, entry, at);
  if (id === null) throw new Error("entry refused");
  return id;
}

describe("credit ledger", () => {
  test("entries come back oldest first and feed the windows", async () => {
    const { db, jobId } = await setup();
    const hold = await put(db, "alice", { kind: "hold", credits: 200, jobId }, ago(2 * HOUR));
    await put(db, "alice", { kind: "charge", credits: 120, holdId: hold }, ago(HOUR));
    await put(db, "alice", { kind: "release", credits: 80, holdId: hold }, ago(HOUR));
    expect((await listCreditEvents(db, "alice", NOW)).map((e) => [e.kind, e.credits, e.holdId])).toEqual([["hold", 200, null], ["charge", 120, hold], ["release", 80, hold]]);
    const [w5, w24, w7] = await getCreditWindows(db, "alice", NOW);
    expect([w5?.used, w24?.used, w7?.used]).toEqual([120, 120, 120]);
    expect(w5?.remaining).toBe(480);
    expect(w5?.oldestExpiresAt).toEqual(new Date(ago(HOUR).getTime() + 5 * HOUR));
  });

  test("a user's ledger is their own: another user's entries never count or show", async () => {
    const { db, jobId, bobJobId } = await setup();
    await put(db, "alice", { kind: "hold", credits: 500, jobId }, ago(HOUR));
    await put(db, "bob", { kind: "hold", credits: 10, jobId: bobJobId }, ago(HOUR));
    expect((await getCreditWindows(db, "bob", NOW))[0]?.used).toBe(10);
    expect(await listCreditEvents(db, "carol", NOW)).toEqual([]);
    expect(await canSpendCredits(db, "carol", 600, NOW)).toBe(true);
  });

  test("a hold cannot point at another user's job, and nothing is written", async () => {
    const { db, bobJobId } = await setup();
    expect(await recordCreditEvent(db, "alice", { kind: "hold", credits: 50, jobId: bobJobId }, NOW)).toBeNull();
    expect(await db.select().from(creditEvent)).toEqual([]);
  });

  test("a charge or release must name a hold of the same user; nothing is written otherwise", async () => {
    const { db, jobId, bobJobId } = await setup();
    const alice = await put(db, "alice", { kind: "hold", credits: 50, jobId }, ago(HOUR));
    const bob = await put(db, "bob", { kind: "hold", credits: 50, jobId: bobJobId }, ago(HOUR));
    const charge = await put(db, "alice", { kind: "charge", credits: 1, holdId: alice }, ago(HOUR));
    expect(await recordCreditEvent(db, "alice", { kind: "charge", credits: 1, holdId: bob }, NOW)).toBeNull();
    expect(await recordCreditEvent(db, "alice", { kind: "release", credits: 1, holdId: 9_999 }, NOW)).toBeNull();
    // A charge is not a hold.
    expect(await recordCreditEvent(db, "alice", { kind: "release", credits: 1, holdId: charge }, NOW)).toBeNull();
    expect(await db.select().from(creditEvent)).toHaveLength(3);
  });

  test("the table refuses a charge with no hold and a hold with a hold_id", async () => {
    const { db } = await setup();
    await refused(() => db.insert(creditEvent).values({ userId: "alice", kind: "charge", credits: 5 }));
    const [h] = await db.insert(creditEvent).values({ userId: "alice", kind: "hold", credits: 5 }).returning({ id: creditEvent.id });
    await refused(() => db.insert(creditEvent).values({ userId: "alice", kind: "hold", credits: 5, holdId: h?.id }));
  });

  test("a hold with no job is allowed", async () => {
    const { db } = await setup();
    await put(db, "alice", { kind: "hold", credits: 5 }, ago(HOUR));
    expect((await getCreditWindows(db, "alice", NOW))[0]?.used).toBe(5);
  });

  test("entries older than 7 days are not read; those inside still are", async () => {
    const { db } = await setup();
    await put(db, "alice", { kind: "hold", credits: 9 }, ago(168 * HOUR));
    await put(db, "alice", { kind: "hold", credits: 7 }, ago(168 * HOUR - 1));
    expect((await listCreditEvents(db, "alice", NOW)).map((e) => e.credits)).toEqual([7]);
  });

  test("canSpendCredits is true only when all three windows have room", async () => {
    const { db } = await setup();
    await put(db, "alice", { kind: "hold", credits: 725 }, ago(6 * HOUR));
    await put(db, "alice", { kind: "hold", credits: 725 }, ago(20 * HOUR));
    expect(await canSpendCredits(db, "alice", 50, NOW)).toBe(true);
    expect(await canSpendCredits(db, "alice", 51, NOW)).toBe(false);
  });

  test("a hold blocks spending until it is released", async () => {
    const { db, jobId } = await setup();
    const hold = await put(db, "alice", { kind: "hold", credits: 600, jobId }, ago(HOUR));
    expect(await canSpendCredits(db, "alice", 1, NOW)).toBe(false);
    await put(db, "alice", { kind: "release", credits: 600, holdId: hold }, ago(60_000));
    expect(await canSpendCredits(db, "alice", 600, NOW)).toBe(true);
  });

  test("credits must be whole and not negative, in the repo and in the table", async () => {
    const { db } = await setup();
    await refused(() => recordCreditEvent(db, "alice", { kind: "hold", credits: -1 }, NOW));
    await refused(() => recordCreditEvent(db, "alice", { kind: "hold", credits: 1.5 }, NOW));
    await refused(() => db.insert(creditEvent).values({ userId: "alice", kind: "hold", credits: -5 }));
    expect(await db.select().from(creditEvent)).toEqual([]);
  });

  test("a purged job changes nothing: a released hold still does not count, a charged hold counts once", async () => {
    const { db, jobId } = await setup();
    const released = await put(db, "alice", { kind: "hold", credits: 300, jobId }, ago(2 * HOUR));
    await put(db, "alice", { kind: "release", credits: 300, holdId: released }, ago(HOUR));
    const charged = await put(db, "alice", { kind: "hold", credits: 100, jobId }, ago(2 * HOUR));
    await put(db, "alice", { kind: "charge", credits: 40, holdId: charged }, ago(HOUR));
    await put(db, "alice", { kind: "release", credits: 60, holdId: charged }, ago(HOUR));
    expect((await getCreditWindows(db, "alice", NOW))[0]?.used).toBe(40);
    await db.delete(job).where(eq(job.id, jobId));
    expect((await listCreditEvents(db, "alice", NOW)).every((e) => e.jobId === null)).toBe(true);
    expect((await getCreditWindows(db, "alice", NOW)).map((w) => w.used)).toEqual([40, 40, 40]);
    expect(await canSpendCredits(db, "alice", 560, NOW)).toBe(true);
  });

  test("a charge takes its job from its hold; deleting the user removes the whole ledger", async () => {
    const { db, jobId } = await setup();
    const hold = await put(db, "alice", { kind: "hold", credits: 40, jobId }, ago(2 * HOUR));
    await put(db, "alice", { kind: "charge", credits: 40, holdId: hold }, ago(HOUR));
    expect((await listCreditEvents(db, "alice", NOW)).map((e) => e.jobId)).toEqual([jobId, jobId]);
    await db.delete(user).where(eq(user.id, "alice"));
    expect(await db.select().from(creditEvent)).toEqual([]);
  });
});

describe("credit ledger: release once, per-user lock (A-008)", () => {
  test("a second release of one hold writes nothing and returns null; the database enforces it too", async () => {
    const { db, jobId } = await setup();
    const hold = await put(db, "alice", { kind: "hold", credits: 40, jobId }, ago(2 * HOUR));
    expect(await recordCreditEvent(db, "alice", { kind: "release", credits: 40, holdId: hold }, ago(HOUR))).not.toBeNull();
    expect(await recordCreditEvent(db, "alice", { kind: "release", credits: 40, holdId: hold }, ago(HOUR / 2))).toBeNull();
    expect((await listCreditEvents(db, "alice", NOW)).filter((e) => e.kind === "release")).toHaveLength(1);
    // A raw insert that skips the repo meets the unique index.
    await refused(() => db.insert(creditEvent).values({ userId: "alice", jobId, holdId: hold, kind: "release", credits: 1, createdAt: ago(1) }));
  });

  test("withUserCreditLock runs its callback in one transaction: a throw rolls everything back", async () => {
    const { db, jobId } = await setup();
    await refused(() =>
      withUserCreditLock(db, "alice", async (tx) => {
        await recordCreditEvent(tx, "alice", { kind: "hold", credits: 10, jobId }, ago(HOUR));
        throw new Error("boom");
      }),
    );
    expect(await listCreditEvents(db, "alice", NOW)).toEqual([]);
  });
});

describe("credit ledger: two holds racing for one user's windows", () => {
  // What this can and cannot show. PGlite runs one connection and serialises transactions, so even without the advisory
  // lock the two callbacks could not interleave here: this test proves the check-then-hold logic is correct when each
  // caller sees the other's finished hold, and that the lock path runs and does not deadlock. It cannot prove the lock
  // itself excludes two real connections. That needs a real server: run it with TEST_DATABASE_URL set (`test:pg`), where
  // the two transactions really overlap and only pg_advisory_xact_lock keeps both from passing the check.
  test("holds that together exceed a window grant at most one, and no window goes negative", async () => {
    const { db, jobId } = await setup();
    const second = await enqueueJob(db, { kind: "k", userId: "alice" }, ago(10 * HOUR));
    const fiveHour = CREDIT_WINDOWS[0];
    if (fiveHour === undefined) throw new Error("no credit windows");
    // Each fits alone, the two together do not: the same check-then-hold startJobCredits does under the lock.
    const amount = Math.floor(fiveHour.limit * 0.6);
    expect(amount * 2).toBeGreaterThan(fiveHour.limit);

    const tryHold = (id: string): Promise<boolean> =>
      withUserCreditLock(db, "alice", async (tx) => {
        const windows = await getCreditWindows(tx, "alice", NOW);
        if (windows.some((w) => w.remaining < amount)) return false;
        return (await recordCreditEvent(tx, "alice", { kind: "hold", credits: amount, jobId: id }, NOW)) !== null;
      });

    const granted = await Promise.all([tryHold(jobId), tryHold(second.id)]);
    expect(granted.filter(Boolean)).toHaveLength(1);
    const windows = await getCreditWindows(db, "alice", NOW);
    for (const w of windows) {
      expect(w.remaining).toBeGreaterThanOrEqual(0);
      expect(w.used).toBeLessThanOrEqual(w.limit);
    }
    expect(windows[0]?.used).toBe(amount);
  });
});
