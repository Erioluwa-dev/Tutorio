import { describe, expect, test } from "bun:test";
import { applyFrame, describeStage, emptyRun, STAGE_WORDS, type WireRunEvent } from "./run-steps";

const T0 = "2026-01-01T10:00:00.000Z";
const row = (seq: number, over: Partial<WireRunEvent> = {}): WireRunEvent => ({
  seq,
  runId: `r${String(seq)}`,
  parentId: null,
  kind: "stage",
  stage: "write_questions",
  state: "running",
  counts: { done: 0, total: 3 },
  startedAt: T0,
  finishedAt: null,
  ...over,
});

describe("student wording", () => {
  test("every stage code the pipelines emit has student wording, in one table", () => {
    for (const code of ["write_questions", "sandbox_run", "recompute", "independent_solve", "notes", "notes_plan", "notes_section", "notes_fallback"]) {
      expect(STAGE_WORDS[code]).toBeDefined();
    }
  });

  test("an unknown code reads as a plain generic step and never shows the code", () => {
    const words = describeStage("some_new_stage", "succeeded", { done: 2, total: 2 });
    expect(words.title).not.toContain("some_new_stage");
    expect(words.detail).not.toContain("some_new_stage");
  });

  test("counts read as 'passed of total' once a step finishes", () => {
    expect(describeStage("recompute", "succeeded", { done: 9, total: 9, passed: 9, failed: 0 }).detail).toContain("9 of 9");
    // One of something reads in the singular.
    expect(describeStage("pack_quiz", "succeeded", { done: 1, total: 1 }).detail).toBe("Wrote 1 practice question");
    expect(describeStage("pack_quiz", "succeeded", { done: 3, total: 3 }).detail).toBe("Wrote 3 practice questions");
    expect(describeStage("pack_flashcards", "succeeded", { done: 1, total: 1 }).detail).toBe("Made 1 flashcard");
    expect(describeStage("recompute", "running", { done: 0, total: 9 }).detail).not.toContain("0 of 9");
  });

  test("no model, tier or tool names reach the wording", () => {
    const all = JSON.stringify(STAGE_WORDS).toLowerCase();
    for (const banned of ["gemini", "openrouter", "tier", "tool", "claude", "gpt", "llm", "prompt"]) expect(all).not.toContain(banned);
  });
});

describe("folding the stream", () => {
  test("a later row for the same step replaces the earlier one and keeps its place", () => {
    let run = emptyRun();
    run = applyFrame(run, { type: "run", row: row(1) });
    run = applyFrame(run, { type: "run", row: row(2, { runId: "other", stage: "recompute" }) });
    run = applyFrame(run, { type: "run", row: row(3, { runId: "r1", state: "succeeded", counts: { done: 3, total: 3, passed: 3 } }) });
    expect(run.steps.map((s) => s.runId)).toEqual(["r1", "other"]);
    expect(run.steps[0]?.state).toBe("succeeded");
    expect(run.lastSeq).toBe(3);
  });

  test("a replayed row (after a reconnect) changes nothing", () => {
    const once = applyFrame(emptyRun(), { type: "run", row: row(1) });
    expect(applyFrame(once, { type: "run", row: row(1) })).toEqual(once);
  });

  test("nested note steps hang under their parent", () => {
    let run = emptyRun();
    run = applyFrame(run, { type: "run", row: row(1, { runId: "notes1", stage: "notes" }) });
    run = applyFrame(run, { type: "run", row: row(2, { runId: "plan1", parentId: "notes1", stage: "notes_plan" }) });
    run = applyFrame(run, { type: "run", row: row(3, { runId: "sec1", parentId: "notes1", stage: "notes_section" }) });
    expect(run.steps).toHaveLength(1);
    expect(run.steps[0]?.children.map((c) => c.stage)).toEqual(["notes_plan", "notes_section"]);
  });

  test("a child that arrives before its parent is shown at the top level instead of being lost", () => {
    const run = applyFrame(emptyRun(), { type: "run", row: row(1, { parentId: "missing" }) });
    expect(run.steps).toHaveLength(1);
  });

  test("a paused provider step gives the retry time: when it began plus the wait in minutes", () => {
    const run = applyFrame(emptyRun(), { type: "run", row: row(1, { stage: "provider", state: "paused", counts: { done: 1, total: 15 } }) });
    expect(run.paused?.retryAt).toBe("2026-01-01T10:15:00.000Z");
  });

  test("the pause clears when a later step runs", () => {
    let run = applyFrame(emptyRun(), { type: "run", row: row(1, { stage: "provider", state: "paused", counts: { done: 1, total: 15 } }) });
    run = applyFrame(run, { type: "run", row: row(2, { runId: "later" }) });
    expect(run.paused).toBeNull();
  });

  test("the end frame carries the limited shortfall and when credits free up", () => {
    const run = applyFrame(emptyRun(), { type: "end", data: { status: "failed", limited: { shortfall: 40, nextAvailableAt: "2026-01-01T12:00:00.000Z" } } });
    expect(run.ended).toBe("failed");
    expect(run.limited).toEqual({ shortfall: 40, nextAvailableAt: "2026-01-01T12:00:00.000Z" });
  });

  test("a credits row without an end frame still shows the shortfall", () => {
    const run = applyFrame(emptyRun(), { type: "run", row: row(1, { stage: "credits", state: "failed", counts: { done: 0, total: 25 } }) });
    expect(run.limited).toEqual({ shortfall: 25, nextAvailableAt: null });
    expect(run.steps).toHaveLength(0);
  });

  test("a failed provider (retries used up) is recorded", () => {
    const run = applyFrame(emptyRun(), { type: "run", row: row(1, { stage: "provider", state: "failed", counts: { done: 5, total: 5 } }) });
    expect(run.providerFailed).toBe(true);
  });
});
