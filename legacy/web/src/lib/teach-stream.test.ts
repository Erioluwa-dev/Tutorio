import { describe, expect, test } from "bun:test";
import type { LearningService, ProseSink } from "@tutorio/learning";
import { createEventParser, type TeachEvent } from "./teach-events";
import { isSameOrigin, teachStreamFlow } from "./teach-stream";

interface Seen {
  getView: [string, string][];
  stream: { userId: string; sessionId: string }[];
}

type Streamer = (sink: ProseSink) => Promise<{ ok: true } | { ok: false; code: "conflict" | "not_found" }>;

function fakeService(seen: Seen, owner: string, streamer: Streamer = () => Promise.resolve({ ok: true })): LearningService {
  const unused = () => Promise.reject(new Error("unused"));
  return {
    getView: (userId, sessionId) => {
      seen.getView.push([userId, sessionId]);
      return Promise.resolve(
        userId === owner
          ? ({ ok: true, value: {} } as never)
          : { ok: false, error: { code: "not_found", message: "INTERNAL no row for user" } },
      );
    },
    streamExplanation: async (userId, sessionId, sink) => {
      seen.stream.push({ userId, sessionId });
      const r = await streamer(sink);
      return r.ok ? ({ ok: true, value: {} } as never) : { ok: false, error: { code: r.code, message: "INTERNAL stack" } };
    },
    startCourse: unused,
    startReview: unused,
    getCourseDetail: unused,
    getConceptMastery: unused,
    getSessionSummary: unused,
    reportQuestion: unused,
    reportContent: unused,
    startTopicCourse: unused,
    startSession: unused,
    submitAnswer: unused,
    askTutor: unused,
    requestHint: unused,
    continue: unused,
    pause: unused,
    resume: unused,
    getDashboard: unused,
    getCourseProgress: unused,
    getStudyNote: unused,
    requestStudyNote: unused,
    regenerateStudyNote: unused,
    exportStudyNote: unused,
  };
}

const fresh = (): Seen => ({ getView: [], stream: [] });
const signedIn = (id: string) => () => Promise.resolve({ user: { id } });

async function events(res: Response): Promise<TeachEvent[]> {
  const parse = createEventParser();
  return parse(await res.text());
}

describe("teachStreamFlow", () => {
  test("rejects a signed-out request before touching the service", async () => {
    const seen = fresh();
    const res = await teachStreamFlow({ learning: fakeService(seen, "u1"), getSession: () => Promise.resolve(null) }, "s1", new AbortController().signal);
    expect(res.status).toBe(401);
    expect(seen).toEqual({ getView: [], stream: [] });
    expect(JSON.stringify(await res.json())).not.toContain("INTERNAL");
  });

  test("a session owned by someone else is a 404 and nothing is generated", async () => {
    const seen = fresh();
    const res = await teachStreamFlow({ learning: fakeService(seen, "owner"), getSession: signedIn("intruder") }, "s1", new AbortController().signal);
    expect(res.status).toBe(404);
    expect(seen.getView).toEqual([["intruder", "s1"]]);
    expect(seen.stream).toEqual([]);
    expect(await res.text()).not.toContain("INTERNAL");
  });

  test("the user id comes only from the server-side session", async () => {
    const seen = fresh();
    const res = await teachStreamFlow({ learning: fakeService(seen, "u1"), getSession: signedIn("u1") }, "s1", new AbortController().signal);
    await res.text();
    expect(seen.stream).toEqual([{ userId: "u1", sessionId: "s1" }]);
  });

  test("rejects malformed session ids", async () => {
    const seen = fresh();
    const deps = { learning: fakeService(seen, "u1"), getSession: signedIn("u1") };
    for (const bad of ["", "   ", undefined, 42, "x".repeat(201)]) {
      const res = await teachStreamFlow(deps, bad, new AbortController().signal);
      expect(res.status).toBe(400);
    }
    expect(seen).toEqual({ getView: [], stream: [] });
  });

  test("streams prose events then done", async () => {
    const res = await teachStreamFlow(
      {
        learning: fakeService(fresh(), "u1", (sink) => {
          sink.onText("Hello ");
          sink.onText("wor\nld \u{1F600}");
          return Promise.resolve({ ok: true });
        }),
        getSession: signedIn("u1"),
      },
      "s1",
      new AbortController().signal,
    );
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("application/x-ndjson");
    expect(res.headers.get("cache-control")).toContain("no-store");
    expect(await events(res)).toEqual([{ t: "text", text: "Hello " }, { t: "text", text: "wor\nld \u{1F600}" }, { t: "done" }]);
  });

  test("a retraction is forwarded before done", async () => {
    const res = await teachStreamFlow(
      {
        learning: fakeService(fresh(), "u1", (sink) => {
          sink.onText("draft");
          sink.onDiscard();
          return Promise.resolve({ ok: true });
        }),
        getSession: signedIn("u1"),
      },
      "s1",
      new AbortController().signal,
    );
    expect((await events(res)).map((e) => e.t)).toEqual(["text", "discard", "done"]);
  });

  test("service errors become a friendly error event with no internals", async () => {
    const res = await teachStreamFlow(
      { learning: fakeService(fresh(), "u1", () => Promise.resolve({ ok: false, code: "conflict" })), getSession: signedIn("u1") },
      "s1",
      new AbortController().signal,
    );
    const out = await events(res);
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({ t: "error", refresh: true });
    expect(JSON.stringify(out)).not.toContain("INTERNAL");
  });

  test("an exception becomes a generic error event", async () => {
    const res = await teachStreamFlow(
      { learning: fakeService(fresh(), "u1", () => Promise.reject(new Error("db password leaked"))), getSession: signedIn("u1") },
      "s1",
      new AbortController().signal,
    );
    const text = await res.text();
    expect(text).not.toContain("leaked");
    expect(JSON.parse(text.trim()) as unknown).toEqual({ t: "error", message: "Something went wrong. Please try again.", refresh: false });
  });

  test("aborting the request aborts generation", async () => {
    const request = new AbortController();
    let seenSignal: AbortSignal | undefined;
    const res = await teachStreamFlow(
      {
        learning: fakeService(fresh(), "u1", (sink) => {
          seenSignal = sink.signal;
          request.abort();
          return Promise.resolve({ ok: true });
        }),
        getSession: signedIn("u1"),
      },
      "s1",
      request.signal,
    );
    await res.text();
    expect(seenSignal?.aborted).toBe(true);
  });
});

describe("isSameOrigin", () => {
  const req = (h: Record<string, string>) => ({ url: "http://app.test/api/learn/s1/teach", headers: new Headers(h) });
  test("allows a matching or missing Origin and rejects another site", () => {
    expect(isSameOrigin(req({ origin: "http://app.test", host: "app.test" }))).toBe(true);
    expect(isSameOrigin(req({ host: "app.test" }))).toBe(true);
    expect(isSameOrigin(req({ origin: "https://evil.test", host: "app.test" }))).toBe(false);
    expect(isSameOrigin(req({ origin: "null", host: "app.test" }))).toBe(false);
  });
});

describe("createEventParser", () => {
  test("handles any chunking and skips damaged lines", () => {
    const lines = [{ t: "text", text: "aé\u{1F600}" }, { t: "done" }].map((e) => JSON.stringify(e)).join("\n") + "\nnot json\n{\"t\":\"bogus\"}\n";
    for (let size = 1; size <= 9; size++) {
      const parse = createEventParser();
      const out: TeachEvent[] = [];
      for (let i = 0; i < lines.length; i += size) out.push(...parse(lines.slice(i, i + size)));
      expect(out).toEqual([{ t: "text", text: "aé\u{1F600}" }, { t: "done" }]);
    }
  });
});
