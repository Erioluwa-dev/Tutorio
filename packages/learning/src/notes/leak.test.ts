import { describe, expect, test } from "bun:test";
import type { Question, StudyNoteContent } from "@tutorio/core";
import { leakingTargets, leakTargets, scrubNote } from "./leak";

const q = (id: string, prompt: string, answer: string): Question => ({
  id,
  concept_ids: ["c"],
  variant_group: id,
  difficulty: 1,
  answer_type: "exact_value",
  prompt,
  expected_answer: answer,
  is_transfer: true,
  source: "authored",
});

const factorial = q("t1", "What does fact(5) return for the function def fact(n) that multiplies n by fact(n - 1)?", "120");
const countdown = q("t2", "How many frames does def countdown(n) use at its peak?", "5");
const mc: Question = {
  ...q("t3", "Which base case stops the recursion in this walk-through?", "b"),
  answer_type: "multiple_choice",
  options: [
    { id: "a", text: "no base case at all" },
    { id: "b", text: "return when n reaches zero" },
  ],
};
const targets = leakTargets([factorial, countdown, mc]);

describe("leakingTargets", () => {
  test("catches a verbatim run of the prompt", () => {
    const text = "Remember that def fact(n) that multiplies n by fact(n - 1) is the usual shape.";
    expect(leakingTargets(text, targets, "standard")).toEqual(["t1"]);
  });

  test("catches a paraphrase containing the key", () => {
    expect(leakingTargets("so it returns 120 in the end", targets, "standard")).toEqual(["t1"]);
    expect(leakingTargets("it returns 120.0", targets, "standard")).toEqual(["t1"]);
  });

  test("whole tokens only: 15 does not match key 5", () => {
    expect(leakingTargets("countdown with 15 steps", targets, "strict")).toEqual([]);
  });

  test("generic keys need a prompt identifier in standard mode, never in strict", () => {
    expect(leakingTargets("the answer is 5", targets, "standard")).toEqual([]);
    expect(leakingTargets("countdown peaks at 5", targets, "standard")).toEqual(["t2"]);
    expect(leakingTargets("the answer is 5", targets, "strict")).toEqual(["t2"]);
  });

  test("sheet cues match a complete short key while preserving terms with the same numeric prefix", () => {
    const example = leakTargets([q("short", "What does solve(8) return?", "1")]);
    const options = { explicitShortKeys: true };
    expect(leakingTargets("The output is 1.", example, "standard", options)).toEqual(["short"]);
    expect(leakingTargets("The answer is 1.0.", example, "standard", options)).toEqual(["short"]);
    expect(leakingTargets("The solution is 1.", example, "standard", options)).toEqual(["short"]);
    expect(leakingTargets("The solution is 1-based indexing.", example, "standard", options)).toEqual([]);
    expect(leakingTargets("The output is -1.", example, "standard", options)).toEqual([]);
  });

  test("matches multiple-choice option text, not the option id", () => {
    expect(leakingTargets("choose b", targets, "strict")).toEqual([]);
    expect(leakingTargets("the loop should return when n reaches zero", targets, "standard")).toEqual(["t3"]);
  });
});

const note: StudyNoteContent = {
  schemaVersion: 1,
  tldr: "Recursion solves a problem with smaller copies of itself.",
  keyIdeas: ["Every call needs a base case.", "fact returns 120 for five", "Shrink the input each call."],
  workedExample: null,
  pitfalls: [
    { misconceptionId: null, text: "Forgetting the base case." },
    { misconceptionId: null, text: "Thinking fact(5) gives 120 magically." },
  ],
  tryNext: "Predict how many frames countdown uses at its peak, then check it with 5 as the answer.",
  evidence: {
    masteryState: "DEVELOPING",
    attemptsCounted: 3,
    correct: 2,
    independentCorrect: 1,
    transferCorrect: 0,
    lastAttemptAt: null,
    activeMisconceptions: 0,
    asOf: "2026-10-14T00:00:00.000Z",
  },
  sources: { curriculumVersion: "1", questionIds: [], misconceptionIds: [] },
  fallback: false,
};

describe("scrubNote", () => {
  const ctx = { transfer: targets, unseen: targets, fallbackTldr: "Fallback summary." };

  test("removes leaking ideas and pitfalls and nulls tryNext that hits an unseen item", () => {
    const out = scrubNote(note, null, ctx);
    expect(out.content.keyIdeas).toHaveLength(2);
    expect(out.content.pitfalls).toHaveLength(1);
    expect(out.content.tryNext).toBeNull();
    expect(out.dropped).toEqual(["keyIdeas[1]", "pitfalls[1]", "tryNext"]);
  });

  test("replaces a leaking tldr and drops a leaking worked example and visual", () => {
    const leaky: StudyNoteContent = {
      ...note,
      tldr: "fact(5) is 120",
      tryNext: null,
      workedExample: { sourceQuestionId: null, prompt: "p", answer: "120", steps: ["s"], verifiedBy: "computed" },
    };
    const visual = {
      kind: "flow" as const,
      title: "Flow",
      nodes: [
        { id: "a", label: "returns 120" },
        { id: "b", label: "done" },
      ],
      edges: [],
    };
    const out = scrubNote(leaky, visual, ctx);
    expect(out.content.tldr).toBe("Fallback summary.");
    expect(out.content.workedExample).toBeNull();
    expect(out.visual).toBeNull();
    expect(out.dropped).toEqual(["tldr", "keyIdeas[1]", "pitfalls[1]", "workedExample", "visual"]);
  });

  test("leaves a clean note untouched", () => {
    const clean = { ...note, keyIdeas: ["Every call needs a base case."], pitfalls: [], tryNext: "Trace a small input by hand." };
    const out = scrubNote(clean, null, ctx);
    expect(out.content).toEqual(clean);
    expect(out.dropped).toEqual([]);
  });
});
