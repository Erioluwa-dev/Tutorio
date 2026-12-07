import { describe, expect, test } from "bun:test";
import { canSpendCredits, creditEvent, enqueueJob, getCreditWindows, job, listCreditEvents, recordCreditEvent, user, type Db } from "./index";
import { createTestDb } from "./testing";
import { eq } from "drizzle-orm";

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

describe("credit ledger", () => {
  test("entries come back oldest first and feed the windows", async () => {
    const { db, jobId } = await setup();
    expect(await recordCreditEvent(db, "alice", { kind: "hold", credits: 200, jobId }, ago(2 * HOUR))).toBe(true);
    expect(await recordCreditEvent(db, "alice", { kind: "charge", credits: 120, jobId }, ago(HOUR))).toBe(true);
    expect(await recordCreditEvent(db, "alice", { kind: "release", credits: 80, jobId }, ago(HOUR))).toBe(true);
    expect((await listCreditEvents(db, "alice", NOW)).map((e) => [e.kind, e.credits])).toEqual([["hold", 200], ["charge", 120], ["release", 80]]);
    const [w5, w24, w7] = await getCreditWindows(db, "alice", NOW);
    expect([w5?.used, w24?.used, w7?.used]).toEqual([120, 120, 120]);
    expect(w5?.remaining).toBe(480);
    expect(w5?.nextFreeAt).toEqual(new Date(ago(HOUR).getTime() + 5 * HOUR));
  });

  test("a user's ledger is their own: another user's entries never count or show", async () => {
    const { db, jobId, bobJobId } = await setup();
    await recordCreditEvent(db, "alice", { kind: "charge", credits: 500, jobId }, ago(HOUR));
    await recordCreditEvent(db, "bob", { kind: "charge", credits: 10, jobId: bobJobId }, ago(HOUR));
    expect((await getCreditWindows(db, "bob", NOW))[0]?.used).toBe(10);
    expect(await listCreditEvents(db, "carol", NOW)).toEqual([]);
    expect(await canSpendCredits(db, "carol", 600, NOW)).toBe(true);
  });

  test("an entry cannot point at another user's job, and nothing is written", async () => {
    const { db, bobJobId } = await setup();
    expect(await recordCreditEvent(db, "alice", { kind: "hold", credits: 50, jobId: bobJobId }, NOW)).toBe(false);
    expect(await db.select().from(creditEvent)).toEqual([]);
  });

  test("an entry with no job is allowed", async () => {
    const { db } = await setup();
    expect(await recordCreditEvent(db, "alice", { kind: "charge", credits: 5 }, ago(HOUR))).toBe(true);
    expect((await getCreditWindows(db, "alice", NOW))[0]?.used).toBe(5);
  });

  test("entries older than 7 days are not read; those inside still are", async () => {
    const { db } = await setup();
    await recordCreditEvent(db, "alice", { kind: "charge", credits: 9, jobId: null }, ago(168 * HOUR));
    await recordCreditEvent(db, "alice", { kind: "charge", credits: 7, jobId: null }, ago(168 * HOUR - 1));
    expect((await listCreditEvents(db, "alice", NOW)).map((e) => e.credits)).toEqual([7]);
  });

  test("canSpendCredits is true only when all three windows have room", async () => {
    const { db } = await setup();
    await recordCreditEvent(db, "alice", { kind: "charge", credits: 725 }, ago(6 * HOUR));
    await recordCreditEvent(db, "alice", { kind: "charge", credits: 725 }, ago(20 * HOUR));
    expect(await canSpendCredits(db, "alice", 50, NOW)).toBe(true);
    expect(await canSpendCredits(db, "alice", 51, NOW)).toBe(false);
  });

  test("a hold blocks spending until it is released", async () => {
    const { db, jobId } = await setup();
    await recordCreditEvent(db, "alice", { kind: "hold", credits: 600, jobId }, ago(HOUR));
    expect(await canSpendCredits(db, "alice", 1, NOW)).toBe(false);
    await recordCreditEvent(db, "alice", { kind: "release", credits: 600, jobId }, ago(60_000));
    expect(await canSpendCredits(db, "alice", 600, NOW)).toBe(true);
  });

  test("credits must be whole and not negative, in the repo and in the table", async () => {
    const { db } = await setup();
    await refused(() => recordCreditEvent(db, "alice", { kind: "charge", credits: -1 }, NOW));
    await refused(() => recordCreditEvent(db, "alice", { kind: "charge", credits: 1.5 }, NOW));
    await refused(() => db.insert(creditEvent).values({ userId: "alice", kind: "charge", credits: -5 }));
    expect(await db.select().from(creditEvent)).toEqual([]);
  });

  test("deleting a job keeps its charges; deleting the user removes the ledger", async () => {
    const { db, jobId } = await setup();
    await recordCreditEvent(db, "alice", { kind: "charge", credits: 40, jobId }, ago(HOUR));
    await db.delete(job).where(eq(job.id, jobId));
    expect((await getCreditWindows(db, "alice", NOW))[0]?.used).toBe(40);
    await db.delete(user).where(eq(user.id, "alice"));
    expect(await db.select().from(creditEvent)).toEqual([]);
  });
});
