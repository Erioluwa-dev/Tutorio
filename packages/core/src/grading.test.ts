import { describe, expect, test } from "bun:test";
import type { Question } from "./curriculum";
import { gradeDeterministic } from "./grading";

const base: Question = {
  id: "q", concept_ids: ["c"], variant_group: "g", difficulty: 1, answer_type: "exact_value",
  prompt: "p", expected_answer: "Hello World", is_transfer: false, source: "authored",
};
const outcome = (q: Question, r: string): unknown => gradeDeterministic(q, r);

describe("gradeDeterministic", () => {
  test("normalizes whitespace and case", () => {
    expect(outcome(base, "  hello    WORLD ")).toEqual({ kind: "graded", outcome: "correct" });
    expect(outcome(base, "goodbye")).toEqual({ kind: "graded", outcome: "incorrect" });
  });

  test("compares numbers numerically", () => {
    const q = { ...base, expected_answer: "3" };
    expect(outcome(q, "3.0")).toEqual({ kind: "graded", outcome: "correct" });
    expect(outcome(q, " 3.00 ")).toEqual({ kind: "graded", outcome: "correct" });
    expect(outcome(q, "4")).toEqual({ kind: "graded", outcome: "incorrect" });
    expect(outcome({ ...base, expected_answer: "0" }, "")).toEqual({ kind: "graded", outcome: "incorrect" });
  });

  test("multiple choice compares option id", () => {
    const q: Question = { ...base, answer_type: "multiple_choice", expected_answer: "B", options: [{ id: "A", text: "x" }, { id: "B", text: "y" }] };
    expect(outcome(q, "b")).toEqual({ kind: "graded", outcome: "correct" });
    expect(outcome(q, "A")).toEqual({ kind: "graded", outcome: "incorrect" });
  });

  test("free_text needs the LLM", () => {
    expect(outcome({ ...base, answer_type: "free_text" }, "anything")).toEqual({ kind: "needs_llm" });
  });

  test("missing expected_answer is never correct", () => {
    const { expected_answer: _unused, ...rest } = base;
    expect(outcome(rest, "")).toEqual({ kind: "graded", outcome: "incorrect" });
  });
});
