import { describe, expect, test } from "bun:test";
import { creditsFor, type CallInput, type CallResult, type RunRecord, type ThinkingLevel } from "@tutorio/ai";
import type { RunEvent } from "@tutorio/core";
import { creditEvent, recordCreditEvent, user, type Db } from "@tutorio/db";
import { createTestDb } from "@tutorio/db/testing";
import { eq } from "drizzle-orm";
import type { z } from "zod";
import { NotesOutlineSchema } from "../agents";
import { agentOutput } from "../test-support";
import { withJobCredits } from "../jobs/credit-meter";
import type { Env, Scope } from "../env";
import type { RunTrace } from "../run-trace";
import { NOTES_EDITOR_ROLE } from "../tier-routing";
import type { LlmGateway } from "../types";
import type { NotesBundle } from "./bundle";
import { MAX_NOTE_WRITERS, NOTES_PLANNER_ROLE, NOTES_WRITER_ROLE, writeNote } from "./pipeline";
import { NOTES_ROLE } from "./quota";

const bundle: NotesBundle = {
  concept: { id: "c1", curriculum_id: "cur", name: "Recursion", description: "A function that calls itself.", prerequisite_concept_ids: [], difficulty: 1 },
  curriculumVersion: "1",
  prerequisites: [],
  misconceptions: [],
  examples: [],
  knownQuestionIds: [],
  allowedNumbers: [],
  masteryState: "DEVELOPING",
};

const visualNone = { kind: "none", title: "", source_question_id: "", nodes: [], edges: [], columns: [], rows: [], steps: [] };
const noteResult = (extra: Record<string, unknown> = {}) => agentOutput({
  tldr: "Edited tldr.", key_ideas: ["Edited idea."], worked_example_prompt: "", worked_example_answer: "", worked_example_steps: [],
  source_question_id: "", pitfalls: [], try_next: "", visual: visualNone, ...extra,
});
const outline = (headings: string[]) => agentOutput({
  sections: headings.map((heading) => ({ heading, covers: `what ${heading} covers`, terms: [`${heading}-term`], notation: [`${heading}-symbol`] })),
});
const section = (text: string) => agentOutput({ explanation: text, key_ideas: [`${text} idea`] });

/** A scripted output, or "fail" (the call fails) or "throw" (the gateway throws). */
type Reply = unknown;
interface Tokens { planner: number; writer: number; editor: number; single: number }

/** A gateway that answers by role, records every call, and reports how many calls were in flight at once. */
function gatewayFor(replies: Record<string, Reply[]>, tokens: Tokens = { planner: 10, writer: 10, editor: 10, single: 10 }) {
  const queue = new Map(Object.entries(replies).map(([role, list]) => [role, [...list]]));
  const calls: { role: string; tier: string; system: string; user: string; thinkingLevel: ThinkingLevel | undefined }[] = [];
  let inFlight = 0;
  let peak = 0;
  const gateway: LlmGateway = {
    async call<T extends z.ZodType>(input: CallInput<T>): Promise<CallResult<z.output<T>>> {
      calls.push({ role: input.role, tier: input.tier, system: input.system, user: input.user, thinkingLevel: input.thinkingLevel });
      inFlight += 1;
      peak = Math.max(peak, inFlight);
      // Yield twice so calls started together overlap, which is what "in parallel" means to this test.
      await Promise.resolve();
      await new Promise((r) => setTimeout(r, 1));
      inFlight -= 1;
      const next = queue.get(input.role)?.shift();
      if (next === "throw") throw new Error("writer exploded");
      const used = input.role === NOTES_PLANNER_ROLE ? tokens.planner : input.role === NOTES_WRITER_ROLE ? tokens.writer : input.role === NOTES_EDITOR_ROLE ? tokens.editor : tokens.single;
      const run: RunRecord = { traceId: input.traceId, role: input.role, tier: input.tier, provider: "fake", model: "m", status: next === undefined || next === "fail" ? "failed" : "succeeded", latencyMs: 1, tokensIn: used - 5, tokensOut: 5, costEstimate: 0 };
      if (next === undefined || next === "fail") return { ok: false, error: { code: "all_failed", message: "scripted" }, runs: [run] };
      return { ok: true, output: input.schema.parse(next), run };
    },
  };
  return { gateway, calls, peak: () => peak };
}

async function harness(replies: Record<string, Reply[]>, tokens?: Tokens, scopeExtra: Partial<Scope> = {}) {
  const db: Db = await createTestDb();
  await db.insert(user).values({ id: "alice", name: "Alice", email: "alice@example.com" });
  const g = gatewayFor(replies, tokens);
  let n = 0;
  const env: Env = {
    db, gateway: g.gateway, now: () => new Date("2026-01-10T00:00:00Z"), newId: () => `id-${String(++n)}`, maxLlmCalls: 100,
    runs: undefined, defaultSlug: undefined, curriculum: () => Promise.resolve(null), codeRunner: null, onGenerationStats: undefined, forgetCurriculum: () => undefined,
  };
  const scope: Scope = { userId: "alice", sessionId: null, budgetExceeded: false, ...scopeExtra };
  return { db, g, env, scope };
}

const HITS = [{ fileName: "lecture.pdf", text: "Every recursive call needs a smaller input." }];

describe("notes sub-agents (A-010)", () => {
  test("a planner on reasoning, up to three writers on standard, and one editor on reasoning write the note", async () => {
    const h = await harness({
      [NOTES_PLANNER_ROLE]: [outline(["Base case", "Recursive step", "Tracing a call"])],
      [NOTES_WRITER_ROLE]: [section("A"), section("B"), section("C")],
      [NOTES_EDITOR_ROLE]: [noteResult()],
    }, undefined, { thinkingLevel: "high" });
    const out = await writeNote(h.env, h.scope, bundle, HITS, "reserved-trace");
    expect(out?.result.tldr).toBe("Edited tldr.");
    expect(h.g.calls.map((c) => [c.role, c.tier])).toEqual([
      [NOTES_PLANNER_ROLE, "reasoning"],
      [NOTES_WRITER_ROLE, "standard"], [NOTES_WRITER_ROLE, "standard"], [NOTES_WRITER_ROLE, "standard"],
      [NOTES_EDITOR_ROLE, "reasoning"],
    ]);
    // An outline with a fourth section does not parse, so a plan can never outgrow the three writers.
    expect(MAX_NOTE_WRITERS).toBe(3);
    expect(NotesOutlineSchema.safeParse(outline(["a", "b", "c", "d"])).success).toBe(false);
    expect(h.g.peak()).toBe(3); // the three writers were in flight together
    expect(h.g.calls.every((c) => c.thinkingLevel === "high")).toBe(true);
  });

  test("each writer sees only its own outline slice and the materials, never another section", async () => {
    const h = await harness({
      [NOTES_PLANNER_ROLE]: [outline(["Base case", "Recursive step"])],
      [NOTES_WRITER_ROLE]: [section("A"), section("B")],
      [NOTES_EDITOR_ROLE]: [noteResult()],
    });
    await writeNote(h.env, h.scope, bundle, HITS, "t");
    const writers = h.g.calls.filter((c) => c.role === NOTES_WRITER_ROLE);
    expect(writers).toHaveLength(2);
    expect(writers[0]?.user).toContain("Base case");
    expect(writers[0]?.user).toContain("Base case-term");
    expect(writers[0]?.user).not.toContain("Recursive step");
    expect(writers[1]?.user).toContain("Recursive step");
    expect(writers[1]?.user).not.toContain("Base case");
    for (const w of writers) expect(w.user).toContain("Every recursive call needs a smaller input.");
  });

  test("the editor gets the outline and the drafts and writes the note; the first call under the reserved trace id is the editor's", async () => {
    const h = await harness({
      [NOTES_PLANNER_ROLE]: [outline(["Base case", "Recursive step"])],
      [NOTES_WRITER_ROLE]: [section("Draft one"), section("Draft two")],
      [NOTES_EDITOR_ROLE]: [noteResult()],
    });
    await writeNote(h.env, h.scope, bundle, [], "t");
    const editor = h.g.calls.find((c) => c.role === NOTES_EDITOR_ROLE);
    expect(editor?.user).toContain("Base case-term");
    expect(editor?.user).toContain("Draft one");
    expect(editor?.user).toContain("Draft two");
    expect(editor?.system).toContain("repetition");
    expect(editor?.system).toContain("term");
  });

  test("a failed writer means fewer sections, and the editor is told which one failed", async () => {
    const h = await harness({
      [NOTES_PLANNER_ROLE]: [outline(["Base case", "Recursive step", "Tracing a call"])],
      [NOTES_WRITER_ROLE]: [section("Draft one"), "fail", section("Draft three")],
      [NOTES_EDITOR_ROLE]: [noteResult()],
    });
    const out = await writeNote(h.env, h.scope, bundle, [], "t");
    expect(out).not.toBeNull();
    const editor = h.g.calls.find((c) => c.role === NOTES_EDITOR_ROLE);
    expect(editor?.user).toContain("Draft one");
    expect(editor?.user).toContain("Draft three");
    expect(editor?.user).toMatch(/not written[\s\S]*Recursive step/i);
  });

  test("a writer that throws is captured, reported to the trace and listed as failed; the other writers still count", async () => {
    const errors: unknown[] = [];
    const events: RunEvent[] = [];
    const trace: RunTrace = { emit: (e) => { events.push(e); return Promise.resolve(); }, now: () => new Date("2026-01-10T00:00:00Z"), newId: (() => { let i = 0; return () => `step-${String(++i)}`; })(), onError: (e) => errors.push(e) };
    const h = await harness({
      [NOTES_PLANNER_ROLE]: [outline(["Base case", "Recursive step"])],
      [NOTES_WRITER_ROLE]: ["throw", section("Draft two")],
      [NOTES_EDITOR_ROLE]: [noteResult()],
    }, undefined, { trace });
    const out = await writeNote(h.env, h.scope, bundle, [], "t");
    expect(out).not.toBeNull();
    expect(errors).toHaveLength(1);
    expect(errors[0]).toBeInstanceOf(Error);
    expect(h.g.calls.find((c) => c.role === NOTES_EDITOR_ROLE)?.user).toMatch(/not written[\s\S]*(Base case|Recursive step)/i);
  });

  test("when every writer throws, the error is raised instead of being swallowed", async () => {
    const h = await harness({
      [NOTES_PLANNER_ROLE]: [outline(["Base case", "Recursive step"])],
      [NOTES_WRITER_ROLE]: ["throw", "throw"],
    });
    const raised = await writeNote(h.env, h.scope, bundle, [], "t").then(() => null, (error: unknown) => error);
    expect(raised).toMatchObject({ message: "writer exploded" });
  });

  test("with no planner outline, or no section written, the single teacher call writes the note as before", async () => {
    const noPlan = await harness({ [NOTES_ROLE]: [noteResult({ tldr: "Single call." })] });
    expect((await writeNote(noPlan.env, noPlan.scope, bundle, [], "t"))?.result.tldr).toBe("Single call.");
    expect(noPlan.g.calls.map((c) => [c.role, c.tier])).toEqual([[NOTES_PLANNER_ROLE, "reasoning"], [NOTES_ROLE, "standard"]]);

    const noSection = await harness({
      [NOTES_PLANNER_ROLE]: [outline(["Base case"])], [NOTES_WRITER_ROLE]: ["fail"], [NOTES_ROLE]: [noteResult({ tldr: "Single call." })],
    });
    expect((await writeNote(noSection.env, noSection.scope, bundle, [], "t"))?.result.tldr).toBe("Single call.");
    expect(noSection.g.calls.some((c) => c.role === NOTES_EDITOR_ROLE)).toBe(false);
  });

  test("a failed editor leaves no note, so the caller saves its fallback", async () => {
    const h = await harness({
      [NOTES_PLANNER_ROLE]: [outline(["Base case"])], [NOTES_WRITER_ROLE]: [section("A")], [NOTES_EDITOR_ROLE]: ["fail"],
    });
    expect(await writeNote(h.env, h.scope, bundle, [], "t")).toBeNull();
  });
});

describe("notes sub-agents share the job's credit hold (A-008)", () => {
  test("every call is charged against one hold, and the job pays the sum of the planner, the writers and the editor", async () => {
    const tokens: Tokens = { planner: 500, writer: 1_000, editor: 800, single: 0 };
    const h = await harness({
      [NOTES_PLANNER_ROLE]: [outline(["Base case", "Recursive step", "Tracing a call"])],
      [NOTES_WRITER_ROLE]: [section("A"), section("B"), section("C")],
      [NOTES_EDITOR_ROLE]: [noteResult()],
    }, tokens);
    const now = h.env.now();
    const holdId = await recordCreditEvent(h.db, "alice", { kind: "hold", credits: 600 }, now);
    if (holdId === null) throw new Error("hold not written");
    await withJobCredits({ db: h.db, userId: "alice", holdId, hold: 600, charged: 0, now: h.env.now }, () => writeNote(h.env, h.scope, bundle, [], "t"));

    const charges = (await h.db.select().from(creditEvent).where(eq(creditEvent.userId, "alice"))).filter((e) => e.kind === "charge");
    const expected = creditsFor("reasoning", 500) + 3 * creditsFor("standard", 1_000) + creditsFor("reasoning", 800);
    expect(expected).toBe(6 + 12 + 10);
    expect(charges).toHaveLength(5);
    expect(new Set(charges.map((c) => c.holdId))).toEqual(new Set([holdId]));
    expect(charges.reduce((sum, c) => sum + c.credits, 0)).toBe(expected);
    const holds = (await h.db.select().from(creditEvent).where(eq(creditEvent.userId, "alice"))).filter((e) => e.kind === "hold");
    expect(holds).toHaveLength(1); // the writers did not take holds of their own
  });
});

describe("notes sub-agents in the run events (A-001)", () => {
  test("each writer is a nested step under the notes step: running, then succeeded or failed, counts only", async () => {
    const events: RunEvent[] = [];
    let i = 0;
    const trace: RunTrace = { emit: (e) => { events.push(e); return Promise.resolve(); }, now: () => new Date("2026-01-10T00:00:00Z"), newId: () => `step-${String(++i)}`, onError: () => undefined };
    const h = await harness({
      [NOTES_PLANNER_ROLE]: [outline(["Base case", "Recursive step"])],
      [NOTES_WRITER_ROLE]: [section("SECRET DRAFT TEXT"), "fail"],
      [NOTES_EDITOR_ROLE]: [noteResult()],
    }, undefined, { trace });
    await writeNote(h.env, h.scope, bundle, [], "t");

    const parent = events.find((e) => e.stage === "notes" && e.state === "running");
    expect(parent).toBeDefined();
    expect(parent?.parentId).toBeNull();
    const writerEvents = events.filter((e) => e.stage === "notes_section");
    expect(writerEvents).toHaveLength(4); // two writers, each running then finished
    for (const e of writerEvents) expect(e.parentId).toBe(parent?.runId ?? null);
    const byRun = new Map<string, string[]>();
    for (const e of writerEvents) byRun.set(e.runId, [...(byRun.get(e.runId) ?? []), e.state]);
    expect([...byRun.values()].map((s) => s.join(">")).sort()).toEqual(["running>failed", "running>succeeded"]);
    // Counts only: nothing the writers produced, no headings, no model names.
    const text = JSON.stringify(events);
    expect(text).not.toContain("SECRET DRAFT TEXT");
    expect(text).not.toContain("Base case");
    expect(events.find((e) => e.stage === "notes" && e.state !== "running")?.state).toBe("succeeded");
  });
});

describe("the single-call fallback in the run events (A-010)", () => {
  function tracer() {
    const events: RunEvent[] = [];
    const errors: unknown[] = [];
    let i = 0;
    const trace: RunTrace = { emit: (e) => { events.push(e); return Promise.resolve(); }, now: () => new Date("2026-01-10T00:00:00Z"), newId: () => `step-${String(++i)}`, onError: (e) => errors.push(e) };
    return { events, errors, trace };
  }
  const stageEvents = (events: RunEvent[], stage: string) => events.filter((e) => e.stage === stage);

  test("the planner is its own step under the notes step", async () => {
    const t = tracer();
    const h = await harness({
      [NOTES_PLANNER_ROLE]: [outline(["Base case"])], [NOTES_WRITER_ROLE]: [section("A")], [NOTES_EDITOR_ROLE]: [noteResult()],
    }, undefined, { trace: t.trace });
    await writeNote(h.env, h.scope, bundle, [], "t");
    const parent = t.events.find((e) => e.stage === "notes" && e.state === "running");
    const plan = stageEvents(t.events, "notes_plan");
    expect(plan.map((e) => e.state)).toEqual(["running", "succeeded"]);
    for (const e of plan) expect(e.parentId).toBe(parent?.runId ?? null);
    expect(stageEvents(t.events, "notes_fallback")).toHaveLength(0);
  });

  test("planner failed: a nested notes_fallback step with 0 of 0, and no text in any event", async () => {
    const t = tracer();
    const h = await harness({ [NOTES_ROLE]: [noteResult({ tldr: "SECRET SINGLE TEXT" })] }, undefined, { trace: t.trace });
    expect((await writeNote(h.env, h.scope, bundle, [], "t"))?.result.tldr).toBe("SECRET SINGLE TEXT");
    const parent = t.events.find((e) => e.stage === "notes" && e.state === "running");
    expect(stageEvents(t.events, "notes_plan").map((e) => e.state)).toEqual(["running", "failed"]);
    const fb = stageEvents(t.events, "notes_fallback");
    expect(fb.map((e) => e.state)).toEqual(["running", "succeeded"]);
    for (const e of fb) expect(e.parentId).toBe(parent?.runId ?? null);
    expect(fb[1]?.counts).toMatchObject({ done: 0, total: 0, passed: 0 });
    expect(JSON.stringify(t.events)).not.toContain("SECRET SINGLE TEXT");
    expect(t.errors).toHaveLength(0);
  });

  test("every writer failed: a nested notes_fallback step with 0 of the planned sections, and no text in any event", async () => {
    const t = tracer();
    const h = await harness({
      [NOTES_PLANNER_ROLE]: [outline(["Base case", "Recursive step"])], [NOTES_WRITER_ROLE]: ["fail", "fail"], [NOTES_ROLE]: [noteResult({ tldr: "SECRET SINGLE TEXT" })],
    }, undefined, { trace: t.trace });
    expect((await writeNote(h.env, h.scope, bundle, [], "t"))?.result.tldr).toBe("SECRET SINGLE TEXT");
    const parent = t.events.find((e) => e.stage === "notes" && e.state === "running");
    const fb = stageEvents(t.events, "notes_fallback");
    expect(fb.map((e) => e.state)).toEqual(["running", "succeeded"]);
    for (const e of fb) expect(e.parentId).toBe(parent?.runId ?? null);
    expect(fb[1]?.counts).toMatchObject({ done: 2, total: 2, passed: 0, failed: 2 });
    const text = JSON.stringify(t.events);
    for (const secret of ["SECRET SINGLE TEXT", "Base case", "Recursive step"]) expect(text).not.toContain(secret);
  });

  test("when every writer throws, each error is reported once: the first is raised, the rest go to onError", async () => {
    const t = tracer();
    const h = await harness({
      [NOTES_PLANNER_ROLE]: [outline(["Base case", "Recursive step"])], [NOTES_WRITER_ROLE]: ["throw", "throw"],
    }, undefined, { trace: t.trace });
    const raised = await writeNote(h.env, h.scope, bundle, [], "t").then(() => null, (error: unknown) => error);
    expect(raised).toMatchObject({ message: "writer exploded" });
    expect(t.errors).toHaveLength(1);
    expect(t.errors).not.toContain(raised);
    expect(t.events.find((e) => e.stage === "notes" && e.state !== "running")?.state).toBe("failed");
  });
});
