import { describe, expect, test } from "bun:test";
import { assertCountsOnly, toJobEventRow, type RunEvent } from "@tutorio/core";
import { createTestDb } from "@tutorio/db/testing";
import type { Env, Scope } from "./env";
import { generateConceptQuestions } from "./generation";
import { emitStage, type RunTrace } from "./run-trace";
import type { CodeRunner } from "./sandbox";
import { agentOutput, createFakeGateway } from "./test-support";

function trace(opts: { failEmit?: boolean } = {}): { trace: RunTrace; events: RunEvent[]; errors: unknown[] } {
  const events: RunEvent[] = [];
  const errors: unknown[] = [];
  let n = 0;
  let tick = Date.parse("2026-01-01T00:00:00Z");
  return {
    events,
    errors,
    trace: {
      emit: (e) => {
        if (opts.failEmit === true) return Promise.reject(new Error("db down"));
        events.push(e);
        return Promise.resolve();
      },
      now: () => new Date((tick += 1000)),
      newId: () => `run-${String((n += 1))}`,
      onError: (e) => {
        errors.push(e);
      },
    },
  };
}

describe("emitStage", () => {
  test("emits running then succeeded with the tally, sharing one run id", async () => {
    const t = trace();
    const out = await emitStage(t.trace, "recompute", 4, () => Promise.resolve([1, 2, 3]), (v) => ({ passed: v.length, failed: 4 - v.length }));
    expect(out).toEqual([1, 2, 3]);
    expect(t.events.map((e) => [e.runId, e.state, e.counts])).toEqual([
      ["run-1", "running", { done: 0, total: 4 }],
      ["run-1", "succeeded", { done: 4, total: 4, passed: 3, failed: 1 }],
    ]);
    expect(t.events[1]?.finishedAt).not.toBeNull();
    for (const e of t.events) expect(() => {
      assertCountsOnly(toJobEventRow(e));
    }).not.toThrow();
  });

  test("a throwing stage emits failed and rethrows", async () => {
    const t = trace();
    await emitStage(t.trace, "sandbox_run", 2, () => Promise.reject(new Error("boom")), () => ({ passed: 0 })).catch((e: unknown) => {
      t.errors.push(e);
    });
    expect(t.events.map((e) => e.state)).toEqual(["running", "failed"]);
    expect(String(t.errors[0])).toContain("boom");
  });

  test("a sink that fails never breaks the work; the failure is reported", async () => {
    const t = trace({ failEmit: true });
    const out = await emitStage(t.trace, "recompute", 1, () => Promise.resolve("ok"), () => ({ passed: 1 }));
    expect(out).toBe("ok");
    expect(t.errors).toHaveLength(2);
  });

  test("no trace means no events and the same result", async () => {
    expect(await emitStage(undefined, "recompute", 1, () => Promise.resolve(7), () => ({ passed: 1 }))).toBe(7);
  });
});

describe("generation emits stage events", () => {
  test("writing questions, the sandbox run and the independent solve each report counts, never content", async () => {
    const db = await createTestDb();
    const fake = createFakeGateway();
    const runner: CodeRunner = {
      run: (programs) => Promise.resolve(programs.map((p) => ({ ok: true as const, stdout: `${(typeof p === "string" ? p : p.source).replace(/\D/g, "")}\n` }))),
      supports: () => true,
    };
    const env: Env = {
      db, gateway: fake.gateway, now: () => new Date("2026-01-01T00:00:00Z"), newId: () => crypto.randomUUID(),
      maxLlmCalls: 100, runs: undefined, defaultSlug: undefined, curriculum: () => Promise.resolve(null),
      forgetCurriculum: () => undefined, codeRunner: runner, onGenerationStats: undefined,
    };
    const concept = { key: "output", name: "Reading output", description: "Trace a program's result.", prerequisite_keys: [], difficulty: 2, misconceptions: [] };
    const drafts = [1, 2, 3, 4].map((value) => ({
      kind: "exact_value", prompt: `What does this print? print(${String(value)})`,
      answer: String(value), options: [], hints: ["Trace the output."], difficulty: 2, is_transfer: value === 4,
      wrong_answer_misconceptions: [], rubric_criteria: [], rubric_mistakes: [], rubric_no_credit: [],
      rubric_partial_min: 0, run_code: `print(${String(value)})`, run_language: "python",
    }));
    fake.script("examiner", { out: agentOutput({ questions: drafts }) });
    fake.script("solver", { out: agentOutput({ answers: drafts.map((d, i) => ({ number: i + 1, answer: d.answer })) }) });
    const t = trace();
    const scope: Scope = { userId: "alice", sessionId: null, budgetExceeded: false, trace: t.trace };
    const verified = await generateConceptQuestions(env, scope, { topic: "CSC104", goal: "exam", level: "beginner", domain: "programming" }, [concept], concept);
    expect(verified).not.toBeNull();

    const finished = t.events.filter((e) => e.state === "succeeded");
    const byStage = new Map(finished.map((e) => [e.stage, e.counts]));
    expect(byStage.get("write_questions")).toMatchObject({ total: 4, passed: 4 });
    expect(byStage.get("sandbox_run")).toMatchObject({ total: 4, passed: 4 });
    // Programs confirmed by running need no independent solve, so that stage is not started for them.
    expect(t.events.every((e) => e.kind === "stage")).toBe(true);
    const text = JSON.stringify(t.events);
    for (const d of drafts) expect(text).not.toContain(d.prompt);
    for (const e of t.events) expect(() => {
      assertCountsOnly(toJobEventRow(e));
    }).not.toThrow();
  });

  test("a model-checked key reports the independent solve", async () => {
    const db = await createTestDb();
    const fake = createFakeGateway();
    const env: Env = {
      db, gateway: fake.gateway, now: () => new Date("2026-01-01T00:00:00Z"), newId: () => crypto.randomUUID(),
      maxLlmCalls: 100, runs: undefined, defaultSlug: undefined, curriculum: () => Promise.resolve(null),
      forgetCurriculum: () => undefined, codeRunner: null, onGenerationStats: undefined,
    };
    const concept = { key: "output", name: "Reading output", description: "Trace a program's result.", prerequisite_keys: [], difficulty: 2, misconceptions: [] };
    const drafts = [1, 2, 3, 4].map((value) => ({
      kind: "exact_value", prompt: `What does this print? print(${String(value)})`,
      answer: String(value), options: [], hints: ["Trace the output."], difficulty: 2, is_transfer: value === 4,
      wrong_answer_misconceptions: [], rubric_criteria: [], rubric_mistakes: [], rubric_no_credit: [],
      rubric_partial_min: 0, run_code: `print(${String(value)})`, run_language: "python",
    }));
    fake.script("examiner", { out: agentOutput({ questions: drafts }) });
    // The solver agrees on three of four.
    fake.script("solver", { out: agentOutput({ answers: drafts.map((d, i) => ({ number: i + 1, answer: i === 3 ? "99" : d.answer })) }) });
    const t = trace();
    await generateConceptQuestions(env, { userId: "alice", sessionId: null, budgetExceeded: false, trace: t.trace }, { topic: "CSC104", goal: "exam", level: "beginner", domain: "programming" }, [concept], concept);
    const solve = t.events.find((e) => e.stage === "independent_solve" && e.state === "succeeded");
    expect(solve?.counts).toEqual({ done: 4, total: 4, passed: 3, failed: 1 });
    expect(t.events.find((e) => e.stage === "sandbox_run")).toBeUndefined();
  });
});
