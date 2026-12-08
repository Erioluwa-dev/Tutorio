import { describe, expect, test } from "bun:test";
import type { StoredJobEvent } from "@tutorio/db";
import { jobEventsFlow, type JobEventsDeps } from "./job-events-stream";

const T0 = new Date("2026-01-01T00:00:00Z");
const ev = (seq: number, state: StoredJobEvent["state"] = "running"): StoredJobEvent => ({
  seq,
  runId: `r${String(seq)}`,
  parentId: null,
  kind: "stage",
  stage: "write_questions",
  state,
  counts: { done: seq, total: 3 },
  startedAt: T0,
  finishedAt: null,
});

interface Fake {
  deps: JobEventsDeps;
  listed: { userId: string; afterSeq: number }[];
  sleeps: number[];
  limitedFor: string[];
}

/** `script` is what the job looks like at each poll: its status and the rows it then holds. */
function fake(opts: { session?: string | null; owner?: string | null; exists?: boolean; script: { status: string; rows: StoredJobEvent[]; lastError?: string }[]; maxMs?: number; limited?: { shortfall: number; nextAvailableAt: string | null } | null }): Fake {
  const listed: Fake["listed"] = [];
  const sleeps: number[] = [];
  const limitedFor: string[] = [];
  let poll = 0;
  let now = 0;
  const step = () => opts.script[Math.min(poll, opts.script.length - 1)] ?? { status: "succeeded", rows: [] };
  const deps: JobEventsDeps = {
    getSession: () => Promise.resolve(opts.session === null ? null : { user: { id: opts.session ?? "alice" } }),
    getOwner: () => Promise.resolve(opts.exists === false ? null : { userId: opts.owner === undefined ? "alice" : opts.owner, status: step().status, lastError: step().lastError ?? null }),
    limited: (userId) => {
      limitedFor.push(userId);
      return Promise.resolve(opts.limited ?? null);
    },
    list: (userId, _jobId, afterSeq) => {
      listed.push({ userId, afterSeq });
      const rows = step().rows.filter((r) => r.seq > afterSeq);
      poll++;
      return Promise.resolve(rows);
    },
    sleep: (ms) => {
      sleeps.push(ms);
      now += ms;
      return Promise.resolve();
    },
    clock: () => now,
    pollMs: 1000,
    maxMs: opts.maxMs ?? 60_000,
  };
  return { deps, listed, sleeps, limitedFor };
}

const text = (r: Response): Promise<string> => r.text();
const ids = (body: string): number[] => [...body.matchAll(/^id: (\d+)$/gm)].map((m) => Number(m[1]));
const abort = new AbortController().signal;

describe("job events SSE", () => {
  test("no session: 401, and nothing is read", async () => {
    const f = fake({ session: null, script: [] });
    expect((await jobEventsFlow(f.deps, "j1", null, abort)).status).toBe(401);
    expect(f.listed).toEqual([]);
  });

  test("another user's job: 403; a missing job: 404; neither reads events", async () => {
    const other = fake({ session: "bob", script: [{ status: "running", rows: [ev(1)] }] });
    expect((await jobEventsFlow(other.deps, "j1", null, abort)).status).toBe(403);
    const ownerless = fake({ owner: null, script: [] });
    expect((await jobEventsFlow(ownerless.deps, "j1", null, abort)).status).toBe(403);
    const missing = fake({ exists: false, script: [] });
    expect((await jobEventsFlow(missing.deps, "j1", null, abort)).status).toBe(404);
    expect([...other.listed, ...ownerless.listed, ...missing.listed]).toEqual([]);
  });

  test("sends existing rows on connect, then new rows, then ends when the job is terminal", async () => {
    const f = fake({
      script: [
        { status: "running", rows: [ev(1), ev(2)] },
        { status: "running", rows: [ev(1), ev(2)] },
        { status: "succeeded", rows: [ev(1), ev(2), ev(3, "succeeded")] },
        { status: "succeeded", rows: [ev(1), ev(2), ev(3, "succeeded")] },
      ],
    });
    const res = await jobEventsFlow(f.deps, "j1", null, abort);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("text/event-stream");
    const body = await text(res);
    expect(ids(body)).toEqual([1, 2, 3]);
    expect(body).toContain("event: end");
    expect(body.trim().endsWith("data: {\"status\":\"succeeded\"}")).toBe(true);
    // Reads are scoped to the session's user, and each starts after the last row sent.
    expect(f.listed.every((l) => l.userId === "alice")).toBe(true);
    expect(f.listed.map((l) => l.afterSeq)).toEqual([0, 2, 2, 3]);
    expect(f.sleeps.every((ms) => ms === 1000)).toBe(true);
  });

  test("a job already terminal still sends its rows, then ends at once", async () => {
    const f = fake({ script: [{ status: "failed", rows: [ev(1, "failed")] }] });
    const body = await text(await jobEventsFlow(f.deps, "j1", null, abort));
    expect(ids(body)).toEqual([1]);
    expect(body).toContain('data: {"status":"failed"}');
    expect(f.sleeps).toEqual([]);
  });

  test("Last-Event-ID resumes after that row", async () => {
    const f = fake({ script: [{ status: "succeeded", rows: [ev(1), ev(2), ev(3)] }] });
    const body = await text(await jobEventsFlow(f.deps, "j1", "2", abort));
    expect(ids(body)).toEqual([3]);
    expect(f.listed[0]?.afterSeq).toBe(2);
  });

  test("a stream that outlives its time limit closes so the client reconnects", async () => {
    const f = fake({ maxMs: 3000, script: [{ status: "running", rows: [] }] });
    const body = await text(await jobEventsFlow(f.deps, "j1", null, abort));
    expect(body).toContain("event: timeout");
    expect(f.sleeps.length).toBe(3);
  });

  test("the client leaving stops the loop", async () => {
    const f = fake({ script: [{ status: "running", rows: [] }] });
    const gone = new AbortController();
    gone.abort();
    const body = await text(await jobEventsFlow(f.deps, "j1", null, gone.signal));
    expect(body).not.toContain("event: end");
    expect(f.sleeps).toEqual([]);
  });

  test("a reader that cancels mid-stream: nothing throws and polling stops", async () => {
    const f = fake({ script: [{ status: "running", rows: [ev(1), ev(2)] }] });
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    f.deps.sleep = async () => {
      await gate;
    };
    const res = await jobEventsFlow(f.deps, "j1", null, abort);
    const reader = res.body?.getReader();
    if (reader === undefined) throw new Error("expected a body");
    expect((await reader.read()).done).toBe(false);
    await reader.cancel();
    const polledAtCancel = f.listed.length;
    release();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(f.listed.length).toBe(polledAtCancel);
  });

  test("a failure sends a generic error frame and is logged server-side", async () => {
    const f = fake({ script: [{ status: "running", rows: [] }] });
    f.deps.list = () => Promise.reject(new TypeError("password=hunter2 in query"));
    const logged: string[] = [];
    const original = console.error;
    console.error = (...args: unknown[]) => {
      logged.push(args.map(String).join(" "));
    };
    let body: string;
    try {
      body = await text(await jobEventsFlow(f.deps, "j1", null, abort));
    } finally {
      console.error = original;
    }
    expect(body).toContain("event: error");
    expect(body).toContain("Something went wrong.");
    expect(body).not.toContain("hunter2");
    expect(logged.join("\n")).toContain("job_events.stream_failed");
    expect(logged.join("\n")).toContain("TypeError");
    expect(logged.join("\n")).not.toContain("hunter2");
  });

  test("the event payload carries counts and codes, no Dev Mode fields", async () => {
    const f = fake({ script: [{ status: "succeeded", rows: [ev(1)] }] });
    const body = await text(await jobEventsFlow(f.deps, "j1", null, abort));
    const data = body.split("\n").find((l) => l.startsWith("data: {\"seq\""));
    expect(JSON.parse(String(data).slice(6))).toMatchObject({ seq: 1, stage: "write_questions", counts: { done: 1, total: 3 } });
    expect(body).not.toContain("toolName");
  });

  test("a job that ended with credits_limited ends with the shortfall and when credits free up, computed for its owner", async () => {
    const limited = { shortfall: 40, nextAvailableAt: "2026-01-01T05:00:00.000Z" };
    const f = fake({ limited, script: [{ status: "failed", lastError: "credits_limited", rows: [ev(1, "failed")] }] });
    const body = await text(await jobEventsFlow(f.deps, "j1", null, abort));
    expect(body).toContain(`event: end\ndata: ${JSON.stringify({ status: "failed", limited })}`);
    expect(f.limitedFor).toEqual(["alice"]);
  });

  test("any other ending has no limited field and does not look it up", async () => {
    const f = fake({ limited: { shortfall: 1, nextAvailableAt: null }, script: [{ status: "failed", lastError: "handler_threw", rows: [] }] });
    const body = await text(await jobEventsFlow(f.deps, "j1", null, abort));
    expect(body).toContain('event: end\ndata: {"status":"failed"}');
    expect(f.limitedFor).toEqual([]);
  });
});
