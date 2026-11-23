import { describe, expect, test } from "bun:test";
import { enqueueJob, user } from "@tutorio/db";
import { createTestDb } from "@tutorio/db/testing";
import { createJobRunner } from "@tutorio/learning";
import { handleTick, secretMatches, TICK_BUDGET_MS, type Ticker } from "./job-tick";
import { jobStatusFlow } from "./module-actions";

const request = (secret?: string): Request =>
  new Request("http://localhost/api/jobs/tick", { method: "POST", ...(secret === undefined ? {} : { headers: { "x-jobs-secret": secret } }) });

function spy() {
  const calls: { limit: number; budgetMs: number }[] = [];
  const ticker: Ticker = {
    tick: (o) => {
      calls.push(o);
      return Promise.resolve({ ran: 2, failed: 0, swept: 1 });
    },
  };
  return { calls, runner: () => ticker };
}

describe("secretMatches", () => {
  test("accepts only the exact secret", () => {
    expect(secretMatches("s3cret", "s3cret")).toBe(true);
    expect(secretMatches("s3cre", "s3cret")).toBe(false);
    expect(secretMatches("s3cret!", "s3cret")).toBe(false);
    expect(secretMatches("S3CRET", "s3cret")).toBe(false);
    expect(secretMatches(null, "s3cret")).toBe(false);
    expect(secretMatches("", "")).toBe(false);
    expect(secretMatches("anything", "")).toBe(false);
  });
});

describe("POST /api/jobs/tick", () => {
  test("a missing, wrong or unconfigured secret gets 404 and runs nothing", async () => {
    const s = spy();
    for (const [req, secret] of [
      [request(), "right"],
      [request("wrong"), "right"],
      [request("right"), undefined],
      [request(""), ""],
    ] as const) {
      const res = await handleTick(req, secret, s.runner);
      expect(res.status).toBe(404);
    }
    expect(s.calls).toHaveLength(0);
  });

  test("the right secret runs a tick within the 50 second budget and reports the counts", async () => {
    const s = spy();
    const res = await handleTick(request("right"), "right", s.runner);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ran: 2, failed: 0, swept: 1 });
    expect(s.calls).toEqual([{ limit: 20, budgetMs: TICK_BUDGET_MS }]);
    expect(TICK_BUDGET_MS).toBe(50_000);
  });

  test("with a real runner it runs a due job", async () => {
    const db = await createTestDb();
    await db.insert(user).values({ id: "alice", name: "Alice", email: "alice@example.com" });
    const now = (): Date => new Date();
    const runner = createJobRunner({ db, now, handlers: { ping: () => Promise.resolve({ ok: true }) } });
    await enqueueJob(db, { kind: "ping", userId: "alice" }, now());
    const res = await handleTick(request("k"), "k", () => runner);
    expect(await res.json()).toEqual({ ran: 1, failed: 0, swept: 0 });
  });
});

describe("job status", () => {
  test("a student sees their own job and nobody else's", async () => {
    const db = await createTestDb();
    await db.insert(user).values([
      { id: "alice", name: "Alice", email: "alice@example.com" },
      { id: "bob", name: "Bob", email: "bob@example.com" },
    ]);
    const { id } = await enqueueJob(db, { kind: "x", userId: "alice" }, new Date());
    expect(await jobStatusFlow(db, "alice", { jobId: id })).toEqual({ ok: true, value: { status: "queued", code: null } });
    expect((await jobStatusFlow(db, "bob", { jobId: id })).ok).toBe(false);
    expect((await jobStatusFlow(db, "alice", {})).ok).toBe(false);
  });
});
