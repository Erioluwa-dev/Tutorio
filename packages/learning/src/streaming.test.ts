import { describe, expect, test } from "bun:test";
import { GatewayStreamError, type CallInput, type CallResult, type GatewayStream, type RunRecord } from "@tutorio/ai";
import { recursionCurriculum } from "@tutorio/content";
import { agentRun, seedCurriculum, user, type Db } from "@tutorio/db";
import { createTestDb } from "@tutorio/db/testing";
import type { z } from "zod";
import type { ProseSink } from "./env";
import { createLearningService, createRunBuffer } from "./index";
import { agentOutput, createFakeGateway } from "./test-support";
import type { LearningService, LlmGateway, Result, SessionView } from "./types";

const SLUG = recursionCurriculum.slug;

type StreamStep =
  | { chunks: string[] } // a reply delivered as these raw JSON fragments
  | "no_streaming_target"; // the tier has no target that can stream

/** The scripted non-streaming fake, plus a `stream` that replays raw JSON fragments through the real schema. */
function createStreamingFake(onRun: (run: RunRecord) => void, opts: { withStream: boolean }) {
  const base = createFakeGateway(onRun);
  const streams = new Map<string, StreamStep[]>();
  const streamCalls: string[] = [];

  const run = (input: CallInput<z.ZodType>, status: RunRecord["status"]): RunRecord => ({
    traceId: input.traceId,
    role: input.role,
    tier: input.tier,
    provider: "fake",
    model: "fake-model",
    status,
    latencyMs: 1,
    tokensIn: 10,
    tokensOut: 5,
    costEstimate: 0,
  });

  function stream<T extends z.ZodType>(input: CallInput<T>): GatewayStream<z.output<T>> {
    streamCalls.push(input.role);
    let settle!: (r: CallResult<z.output<T>>) => void;
    const result = new Promise<CallResult<z.output<T>>>((res) => {
      settle = res;
    });
    // eslint-disable-next-line @typescript-eslint/require-await
    async function* deltas(): AsyncGenerator<string, void, void> {
      const step = streams.get(input.role)?.shift();
      if (step === undefined || step === "no_streaming_target") {
        settle({ ok: false, error: { code: "no_capable_target", message: "no streaming target", missing: ["streaming"] }, runs: [] });
        return;
      }
      let finished = false;
      try {
        for (const chunk of step.chunks) yield chunk;
        finished = true;
      } finally {
        // Like the real gateway: a consumer that stops early settles the result.
        if (!finished) settle({ ok: false, error: { code: "stream_failed", message: "stream closed by consumer" }, runs: [] });
      }
      let parsed: z.ZodSafeParseResult<z.output<T>> | null = null;
      try {
        parsed = input.schema.safeParse(JSON.parse(step.chunks.join("")));
      } catch {
        parsed = null;
      }
      if (parsed?.success === true) {
        const ok = run(input, "succeeded");
        onRun(ok);
        settle({ ok: true, output: parsed.data, run: ok });
        return;
      }
      const failed = run(input, "failed");
      onRun(failed);
      settle({ ok: false, error: { code: "stream_failed", message: "invalid reply" }, runs: [failed] });
      throw new GatewayStreamError("invalid reply", [failed]);
    }
    return { deltas: deltas(), result };
  }

  const gateway: LlmGateway = opts.withStream ? { call: base.gateway.call.bind(base.gateway), stream } : { call: base.gateway.call.bind(base.gateway) };
  return {
    gateway,
    callsFor: (role: string) => base.callsFor(role),
    script: (role: string, ...steps: Parameters<typeof base.script> extends [string, ...infer R] ? R : never) => {
      base.script(role, ...steps);
    },
    streamCalls,
    scriptStream(role: string, ...steps: StreamStep[]): void {
      streams.set(role, [...(streams.get(role) ?? []), ...steps]);
    },
  };
}

/** Splits JSON text into small fragments, including mid-escape. */
const fragments = (json: string, size = 7): string[] => json.match(new RegExp(`[\\s\\S]{1,${String(size)}}`, "g")) ?? [];
const reply = (explanation: string, confidence = 0.9): string => JSON.stringify(agentOutput({ explanation }, confidence));

interface Harness {
  db: Db;
  svc: LearningService;
  fake: ReturnType<typeof createStreamingFake>;
  /** Another service over the same database and gateway: a second app process, with its own memory. */
  otherProcess: () => LearningService;
}

async function harness(opts: { withStream?: boolean; maxCalls?: number } = {}): Promise<Harness> {
  const db = await createTestDb();
  await seedCurriculum(db, recursionCurriculum);
  await db.insert(user).values({ id: "alice", name: "alice", email: "alice@example.com" });
  let tick = Date.parse("2026-01-01T00:00:00Z");
  const buffer = createRunBuffer();
  const fake = createStreamingFake(buffer.onRun, { withStream: opts.withStream ?? true });
  const make = () =>
    createLearningService({
      db,
      gateway: fake.gateway,
      curriculumSlug: SLUG,
      now: () => new Date((tick += 1000)),
      runs: buffer,
      ...(opts.maxCalls !== undefined && { limits: { maxLlmCallsPerSession: opts.maxCalls } }),
    });
  return { db, svc: make(), fake, otherProcess: make };
}

function expectOk<T>(r: Result<T>): T {
  if (!r.ok) throw new Error(`${r.error.code}: ${r.error.message}`);
  return r.value;
}

function expectKind<K extends SessionView["kind"]>(v: SessionView, kind: K): Extract<SessionView, { kind: K }> {
  if (v.kind !== kind) throw new Error(`expected ${kind}, got ${v.kind}`);
  return v as Extract<SessionView, { kind: K }>;
}

const teach = (text: string) => ({ out: agentOutput({ explanation: text }) });
const DIAGNOSTIC = { "cs-frames-1": "3", "cs-order-1": "c", "bc-identify-1": "a", "bc-missing-1": "a" };

/** Plays the session up to the feedback screen after a wrong answer (the next step is a reteach). */
async function toFeedback(h: Harness): Promise<string> {
  h.fake.script("teacher.explain", teach("Intro lesson. Try a question."));
  h.fake.script("error_analyzer", {
    out: agentOutput({ error_type: "procedural", misconception_type_id: null, explanation: "That value is off.", next_correction: "" }),
  });
  const courseId = expectOk(await h.svc.startCourse("alice", { curriculumSlug: SLUG, selfReportedConfidence: "low" }));
  const sessionId = expectOk(await h.svc.startSession("alice", { courseId, targetConceptId: "base-case" }));
  let view = expectOk(await h.svc.getView("alice", sessionId));
  while (view.kind === "diagnostic_question") {
    view = expectOk(
      await h.svc.submitAnswer("alice", sessionId, {
        questionId: view.question.id,
        response: (DIAGNOSTIC as Record<string, string>)[view.question.id] ?? "zzz",
        selfReportedConfidence: "medium",
      }),
    );
  }
  expectKind(view, "teaching");
  expectKind(expectOk(await h.svc.continue("alice", sessionId)), "practice_question");
  expectKind(
    expectOk(await h.svc.submitAnswer("alice", sessionId, { questionId: "bc-value-2", response: "9", selfReportedConfidence: "high" })),
    "feedback",
  );
  return sessionId;
}

function collector(signal?: AbortSignal, afterText?: () => void) {
  const events: string[] = [];
  let shown = "";
  const sink: ProseSink = {
    onText(delta) {
      shown += delta;
      events.push(`text:${delta}`);
      afterText?.();
    },
    onDiscard() {
      shown = "";
      events.push("discard");
    },
    signal,
  };
  return { sink, events, shown: () => shown };
}

const runsFor = async (h: Harness, role: string) => (await h.db.select().from(agentRun)).filter((r) => r.role === role);

describe("streamed re-teaching", () => {
  test("defers the explanation, streams its prose, then saves exactly the validated reply", async () => {
    const h = await harness();
    const sessionId = await toFeedback(h);
    const text = 'Think of "empty" as the stopping point.\nTry a fresh question.';

    const pending = expectKind(expectOk(await h.svc.continue("alice", sessionId, { deferExplanation: true })), "reteach");
    expect(pending.pending).toBe(true);
    expect(pending.allowedActions).toEqual(["pause"]);
    expect(h.fake.callsFor("teacher.reteach")).toHaveLength(0);
    expect(h.fake.streamCalls).toEqual([]);

    h.fake.scriptStream("teacher.reteach", { chunks: fragments(reply(text)) });
    const c = collector();
    const done = expectKind(expectOk(await h.svc.streamExplanation("alice", sessionId, c.sink)), "reteach");

    expect(c.events.at(-1)).not.toBe("discard");
    expect(c.shown()).toBe(text);
    expect(c.events.length).toBeGreaterThan(1); // arrived progressively, not in one piece
    expect(done.pending).toBe(false);
    expect(done.explanation).toBe(text);
    expect(done.fallback).toBe(false);
    expect(done.allowedActions).toEqual(["continue", "pause"]);
    // The saved step is what a reload shows.
    expect(expectKind(expectOk(await h.svc.getView("alice", sessionId)), "reteach").explanation).toBe(text);

    const runs = await runsFor(h, "teacher.reteach");
    expect(runs.map((r) => r.status)).toEqual(["succeeded"]);
    expect(runs[0]?.inputReference).toBe("question:bc-value-2");
  });

  test("a reply that fails schema validation discards the streamed text and saves the fallback", async () => {
    const h = await harness();
    const sessionId = await toFeedback(h);
    expectOk(await h.svc.continue("alice", sessionId, { deferExplanation: true }));
    // Valid prose, but the contract's confidence is out of range, so the whole reply is rejected.
    h.fake.scriptStream("teacher.reteach", { chunks: fragments(reply("Looks fine while streaming. Try again.", 7)) });
    const c = collector();
    const done = expectKind(expectOk(await h.svc.streamExplanation("alice", sessionId, c.sink)), "reteach");

    expect(c.events.some((e) => e.startsWith("text:"))).toBe(true);
    expect(c.events.at(-1)).toBe("discard");
    expect(c.shown()).toBe("");
    expect(done.fallback).toBe(true);
    expect(done.pending).toBe(false);
    expect(done.explanation).not.toContain("Looks fine while streaming");
    expect((await runsFor(h, "teacher.reteach")).map((r) => r.status)).toEqual(["failed"]);
  });

  test("a stream that dies after text was shown discards it and saves the fallback", async () => {
    const h = await harness();
    const sessionId = await toFeedback(h);
    expectOk(await h.svc.continue("alice", sessionId, { deferExplanation: true }));
    const cut = fragments(reply("Half of a reply that never finishes"), 9).slice(0, 5);
    h.fake.scriptStream("teacher.reteach", { chunks: cut });
    const c = collector();
    const done = expectKind(expectOk(await h.svc.streamExplanation("alice", sessionId, c.sink)), "reteach");
    expect(c.events.at(-1)).toBe("discard");
    expect(done.fallback).toBe(true);
  });

  test("with no streaming target the ordinary call answers, with nothing streamed", async () => {
    const h = await harness();
    const sessionId = await toFeedback(h);
    expectOk(await h.svc.continue("alice", sessionId, { deferExplanation: true }));
    h.fake.scriptStream("teacher.reteach", "no_streaming_target");
    h.fake.script("teacher.reteach", teach("Plain reply. Try a fresh question."));
    const c = collector();
    const done = expectKind(expectOk(await h.svc.streamExplanation("alice", sessionId, c.sink)), "reteach");
    expect(c.events).toEqual([]);
    expect(done.explanation).toBe("Plain reply. Try a fresh question.");
    expect(done.fallback).toBe(false);
  });

  test("with a gateway that cannot stream at all the ordinary call answers", async () => {
    const h = await harness({ withStream: false });
    const sessionId = await toFeedback(h);
    expectOk(await h.svc.continue("alice", sessionId, { deferExplanation: true }));
    h.fake.script("teacher.reteach", teach("Plain reply. Try a fresh question."));
    const c = collector();
    const done = expectKind(expectOk(await h.svc.streamExplanation("alice", sessionId, c.sink)), "reteach");
    expect(c.events).toEqual([]);
    expect(done.explanation).toBe("Plain reply. Try a fresh question.");
  });

  test("an aborted stream saves nothing and the step stays pending", async () => {
    const h = await harness();
    const sessionId = await toFeedback(h);
    expectOk(await h.svc.continue("alice", sessionId, { deferExplanation: true }));
    h.fake.scriptStream("teacher.reteach", { chunks: fragments(reply("Never saved. Try again.")) });
    const controller = new AbortController();
    const c = collector(controller.signal, () => {
      controller.abort();
    });
    const view = expectKind(expectOk(await h.svc.streamExplanation("alice", sessionId, c.sink)), "reteach");
    expect(view.pending).toBe(true);
    expect(expectKind(expectOk(await h.svc.getView("alice", sessionId)), "reteach").pending).toBe(true);
  });

  test("when nothing is pending it streams nothing and calls no model", async () => {
    const h = await harness();
    const sessionId = await toFeedback(h);
    h.fake.script("teacher.reteach", teach("Saved already. Try again."));
    expectOk(await h.svc.continue("alice", sessionId));
    const c = collector();
    const view = expectOk(await h.svc.streamExplanation("alice", sessionId, c.sink));
    expect(expectKind(view, "reteach").explanation).toBe("Saved already. Try again.");
    expect(c.events).toEqual([]);
    expect(h.fake.streamCalls).toEqual([]);
  });

  test("another user cannot stream someone else's session", async () => {
    const h = await harness();
    await h.db.insert(user).values({ id: "bob", name: "bob", email: "bob@example.com" });
    const sessionId = await toFeedback(h);
    expectOk(await h.svc.continue("alice", sessionId, { deferExplanation: true }));
    const c = collector();
    const r = await h.svc.streamExplanation("bob", sessionId, c.sink);
    expect(r.ok).toBe(false);
    expect(r.ok ? null : r.error.code).toBe("not_found");
    expect(c.events).toEqual([]);
  });
});

describe("streamed teaching", () => {
  /** Two wrong answers in a row: the second leads to a prerequisite check, whose continue teaches. */
  async function toPrerequisiteCheck(h: Harness): Promise<string> {
    h.fake.script("teacher.reteach", teach("Reteach text. Try again."));
    h.fake.script("error_analyzer", "fail", {
      out: agentOutput({ error_type: "conceptual", misconception_type_id: "mis-unreachable-base", explanation: "The empty list is never handled.", next_correction: "" }),
    });
    const sessionId = await toFeedback(h);
    await h.svc.continue("alice", sessionId); // reteach
    await h.svc.continue("alice", sessionId); // retry question
    const second = expectKind(
      expectOk(await h.svc.submitAnswer("alice", sessionId, { questionId: "bc-condition-1", response: "a", selfReportedConfidence: "high" })),
      "feedback",
    );
    expect(second.nextStep).toBe("prerequisite_check");
    expectKind(expectOk(await h.svc.continue("alice", sessionId)), "prerequisite_check");
    return sessionId;
  }

  test("a deferred teaching step streams and then reads like any saved explanation", async () => {
    const h = await harness();
    const sessionId = await toPrerequisiteCheck(h);
    const teachCallsBefore = h.fake.callsFor("teacher.explain").length;

    const pending = expectKind(expectOk(await h.svc.continue("alice", sessionId, { deferExplanation: true })), "teaching");
    expect(pending.pending).toBe(true);
    expect(pending.allowedActions).toEqual(["pause"]);
    expect(h.fake.callsFor("teacher.explain")).toHaveLength(teachCallsBefore);

    const text = "Café \u{1F600} lesson with \\ backslash.\nSecond line. Try a question.";
    h.fake.scriptStream("teacher.explain", { chunks: fragments(reply(text), 5) });
    const c = collector();
    const done = expectKind(expectOk(await h.svc.streamExplanation("alice", sessionId, c.sink)), "teaching");
    expect(c.shown()).toBe(text);
    expect(done.explanation).toBe(text);
    expect(done.pending).toBe(false);
    expect(done.allowedActions).toEqual(["continue", "pause"]);
    expectKind(expectOk(await h.svc.continue("alice", sessionId)), "practice_question");
  });

  test("a failed stream before any text falls back to the ordinary call", async () => {
    const h = await harness();
    const sessionId = await toPrerequisiteCheck(h);
    expectOk(await h.svc.continue("alice", sessionId, { deferExplanation: true }));
    h.fake.scriptStream("teacher.explain", "no_streaming_target");
    h.fake.script("teacher.explain", teach("Ordinary lesson. Try a question."));
    const c = collector();
    const done = expectKind(expectOk(await h.svc.streamExplanation("alice", sessionId, c.sink)), "teaching");
    expect(c.events).toEqual([]);
    expect(done.explanation).toBe("Ordinary lesson. Try a question.");
  });

  test("a concurrent duplicate request waits for the first instead of calling the Teacher again", async () => {
    const h = await harness();
    const sessionId = await toPrerequisiteCheck(h);
    expectOk(await h.svc.continue("alice", sessionId, { deferExplanation: true }));
    const text = "One lesson only. Try a question.";
    const before = (await runsFor(h, "teacher.explain")).length;
    h.fake.scriptStream("teacher.explain", { chunks: fragments(reply(text)) });
    const first = collector();
    const second = collector();
    const [a, b] = await Promise.all([
      h.svc.streamExplanation("alice", sessionId, first.sink),
      h.svc.streamExplanation("alice", sessionId, second.sink),
    ]);
    expect(expectKind(expectOk(a), "teaching").explanation).toBe(text);
    expect(expectKind(expectOk(b), "teaching").explanation).toBe(text);
    expect(second.events).toEqual([]);
    expect(h.fake.streamCalls).toEqual(["teacher.explain"]);
    expect(await runsFor(h, "teacher.explain")).toHaveLength(before + 1);
  });

  test("a duplicate waiting on an abandoned request (a reload) generates the explanation itself", async () => {
    const h = await harness();
    const sessionId = await toPrerequisiteCheck(h);
    expectOk(await h.svc.continue("alice", sessionId, { deferExplanation: true }));
    const text = "Second visit lesson. Try a question.";
    h.fake.scriptStream("teacher.explain", { chunks: fragments(reply("Never saved. Try a question.")) });
    h.fake.scriptStream("teacher.explain", { chunks: fragments(reply(text)) });
    const controller = new AbortController();
    const left = collector(controller.signal, () => {
      controller.abort();
    });
    const reloaded = collector();
    const [a, b] = await Promise.all([
      h.svc.streamExplanation("alice", sessionId, left.sink),
      h.svc.streamExplanation("alice", sessionId, reloaded.sink),
    ]);
    expect(expectKind(expectOk(a), "teaching").pending).toBe(true);
    expect(expectKind(expectOk(b), "teaching").explanation).toBe(text);
    expect(reloaded.shown()).toBe(text);
  });

  test("a duplicate request in another process waits for the claim holder instead of calling the Teacher", async () => {
    const h = await harness();
    const sessionId = await toPrerequisiteCheck(h);
    expectOk(await h.svc.continue("alice", sessionId, { deferExplanation: true }));
    const text = "One lesson across processes. Try a question.";
    h.fake.scriptStream("teacher.explain", { chunks: fragments(reply(text)) });
    const other = h.otherProcess();
    const first = collector();
    const second = collector();
    const [a, b] = await Promise.all([
      h.svc.streamExplanation("alice", sessionId, first.sink),
      other.streamExplanation("alice", sessionId, second.sink),
    ]);
    expect(expectKind(expectOk(a), "teaching").explanation).toBe(text);
    expect(expectKind(expectOk(b), "teaching").explanation).toBe(text);
    expect(h.fake.streamCalls).toEqual(["teacher.explain"]);
  });

  test("a request abandoned mid-stream releases its claim, so the next visit generates at once", async () => {
    const h = await harness();
    const sessionId = await toPrerequisiteCheck(h);
    expectOk(await h.svc.continue("alice", sessionId, { deferExplanation: true }));
    h.fake.scriptStream("teacher.explain", { chunks: fragments(reply("Never saved. Try a question.")) });
    const controller = new AbortController();
    const left = collector(controller.signal, () => {
      controller.abort();
    });
    expect(expectKind(expectOk(await h.svc.streamExplanation("alice", sessionId, left.sink)), "teaching").pending).toBe(true);
    const text = "Generated on the next visit. Try a question.";
    h.fake.scriptStream("teacher.explain", { chunks: fragments(reply(text)) });
    const started = Date.now();
    const next = await h.otherProcess().streamExplanation("alice", sessionId, collector().sink);
    expect(expectKind(expectOk(next), "teaching").explanation).toBe(text);
    expect(Date.now() - started).toBeLessThan(5_000);
  });

  test("the fallback after a failed stream is a model call too, so it is refused once the session budget is spent", async () => {
    // How many calls the session has made by the time the explanation streams.
    const probe = await harness();
    const probeSession = await toPrerequisiteCheck(probe);
    expectOk(await probe.svc.continue("alice", probeSession, { deferExplanation: true }));
    // The budget counts calls (distinct traces), not rows: one call that fails over writes a row per attempt.
    const before = new Set((await probe.db.select().from(agentRun)).filter((r) => r.sessionId === probeSession).map((r) => r.traceId)).size;

    // Room for exactly one more call: the stream. Its invalid reply shows nothing, which would normally fall back.
    const h = await harness({ maxCalls: before + 1 });
    const sessionId = await toPrerequisiteCheck(h);
    expectOk(await h.svc.continue("alice", sessionId, { deferExplanation: true }));
    h.fake.scriptStream("teacher.explain", { chunks: ['{"not":"a reply"}'] });
    h.fake.script("teacher.explain", teach("Should never be generated."));
    const plainBefore = h.fake.callsFor("teacher.explain").length; // setup made plain Teacher calls of its own
    const view = expectKind(expectOk(await h.svc.streamExplanation("alice", sessionId, collector().sink)), "teaching");
    expect(h.fake.streamCalls).toEqual(["teacher.explain"]);
    expect(h.fake.callsFor("teacher.explain")).toHaveLength(plainBefore);
    expect(view.explanation).not.toContain("Should never be generated.");
  });

  test("when every route fails the concept description is saved", async () => {
    const h = await harness();
    const sessionId = await toPrerequisiteCheck(h);
    expectOk(await h.svc.continue("alice", sessionId, { deferExplanation: true }));
    h.fake.scriptStream("teacher.explain", "no_streaming_target");
    h.fake.script("teacher.explain", "fail");
    const done = expectKind(expectOk(await h.svc.streamExplanation("alice", sessionId, collector().sink)), "teaching");
    expect(done.fallback).toBe(true);
    expect(done.pending).toBe(false);
    expect(done.explanation.length).toBeGreaterThan(0);
  });
});
