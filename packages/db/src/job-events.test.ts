import { describe, expect, test } from "bun:test";
import type { JobEventRow, RunEvent } from "@tutorio/core";
import { appendJobEvent, enqueueJob, getJobOwner, jobEvent, listJobEvents, listJobEventsForReview, user, type Db } from "./index";
import { createTestDb } from "./testing";

const T0 = new Date("2026-01-01T00:00:00Z");
const event = (over: Partial<RunEvent> = {}): RunEvent => ({
  runId: "r1",
  parentId: null,
  kind: "stage",
  stage: "write_questions",
  state: "running",
  counts: { done: 0, total: 3 },
  startedAt: T0,
  finishedAt: null,
  ...over,
});

async function setup(): Promise<{ db: Db; jobId: string }> {
  const db = await createTestDb();
  await db.insert(user).values([
    { id: "alice", name: "Alice", email: "alice@example.com" },
    { id: "bob", name: "Bob", email: "bob@example.com" },
  ]);
  const { id } = await enqueueJob(db, { kind: "k", userId: "alice" }, T0);
  return { db, jobId: id };
}

/** Drizzle queries are thenables, not promises, so `expect().rejects` cannot take them directly. */
async function refused(run: () => PromiseLike<unknown>): Promise<void> {
  let error: unknown = null;
  try {
    await run();
  } catch (e) {
    error = e;
  }
  expect(error).toBeInstanceOf(Error);
}

describe("job events", () => {
  test("events come back in order, after a given seq, and only for the owner", async () => {
    const { db, jobId } = await setup();
    expect(await appendJobEvent(db, "alice", jobId, event())).toBe(true);
    expect(await appendJobEvent(db, "alice", jobId, event({ state: "succeeded", counts: { done: 3, total: 3, passed: 3 }, finishedAt: T0 }))).toBe(true);
    const all = await listJobEvents(db, "alice", jobId);
    expect(all.map((e) => e.state)).toEqual(["running", "succeeded"]);
    expect(all[1]?.counts).toEqual({ done: 3, total: 3, passed: 3 });
    const first = all[0];
    expect((await listJobEvents(db, "alice", jobId, first?.seq ?? 0)).map((e) => e.state)).toEqual(["succeeded"]);
    expect(await listJobEvents(db, "bob", jobId)).toEqual([]);
  });

  test("the review read returns a job's events whoever owns it, in order", async () => {
    const { db, jobId } = await setup();
    await appendJobEvent(db, "alice", jobId, event());
    await appendJobEvent(db, "alice", jobId, event({ runId: "r2", state: "succeeded", finishedAt: T0 }));
    expect((await listJobEventsForReview(db, jobId)).map((e) => e.runId)).toEqual(["r1", "r2"]);
    expect(await listJobEventsForReview(db, "00000000-0000-0000-0000-000000000000")).toEqual([]);
  });

  test("a paused provider event is stored: counts only", async () => {
    const { db, jobId } = await setup();
    expect(await appendJobEvent(db, "alice", jobId, event({ stage: "provider", state: "paused", counts: { done: 1, total: 5 }, finishedAt: T0 }))).toBe(true);
    expect((await listJobEvents(db, "alice", jobId)).map((e) => [e.stage, e.state])).toEqual([["provider", "paused"]]);
  });

  test("another user cannot append to the job", async () => {
    const { db, jobId } = await setup();
    expect(await appendJobEvent(db, "bob", jobId, event())).toBe(false);
    expect(await listJobEvents(db, "alice", jobId)).toEqual([]);
  });

  test("Dev Mode fields are never stored", async () => {
    const { db, jobId } = await setup();
    await appendJobEvent(db, "alice", jobId, event({ toolName: "bash", args: { cmd: "cat answers.txt" } }));
    const [row] = await db.select().from(jobEvent);
    expect(JSON.stringify(row)).not.toContain("answers.txt");
    expect(Object.keys(row ?? {})).not.toContain("toolName");
  });

  test("question text and answer keys cannot be written: the guard refuses and the table rejects a stage that is text", async () => {
    const { db, jobId } = await setup();
    const prompt = "What is the derivative of x^2?";
    await refused(() => appendJobEvent(db, "alice", jobId, event({ stage: prompt })));
    const smuggled = { ...event(), counts: { done: 1, total: 1, answerKey: "2x" } } as unknown as JobEventRow;
    await refused(() => appendJobEvent(db, "alice", jobId, smuggled));
    // Bypassing the repo: the column check still stops free text.
    await refused(() => db.insert(jobEvent).values({ ...event({ stage: prompt }), jobId, userId: "alice" }));
    expect(await listJobEvents(db, "alice", jobId)).toEqual([]);
  });

  test("the table rejects text in parent_id and a counts object with a foreign key or non-numeric value", async () => {
    const { db, jobId } = await setup();
    const prompt = "What is the derivative of x^2?";
    const insert = (over: Record<string, unknown>) => db.insert(jobEvent).values({ ...event(), ...over, jobId, userId: "alice" });
    await refused(() => insert({ parentId: prompt }));
    await refused(() => insert({ counts: { done: 1, total: 1, answerKey: 2 } }));
    await refused(() => insert({ counts: { done: "1", total: 1 } }));
    await refused(() => insert({ counts: { done: prompt, total: 1 } }));
    await refused(() => insert({ counts: [1, 2] }));
    expect(await listJobEvents(db, "alice", jobId)).toEqual([]);
    await insert({ parentId: "run-1", counts: { done: 1, total: 2, passed: 1, failed: 0 } });
    await insert({ parentId: null });
    expect(await listJobEvents(db, "alice", jobId)).toHaveLength(2);
  });

  test("getJobOwner tells owner and status, null for no such job", async () => {
    const { db, jobId } = await setup();
    expect(await getJobOwner(db, jobId)).toEqual({ userId: "alice", status: "queued", lastError: null });
    expect(await getJobOwner(db, "nope")).toBeNull();
  });
});
