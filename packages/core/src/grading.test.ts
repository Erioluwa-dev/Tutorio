import { describe, expect, test } from "bun:test";
import type { Question } from "./curriculum";
import { compareAnswer, gradeDeterministic } from "./grading";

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

describe("compareAnswer", () => {
  test("numeric tolerance applies when a rule sets it", () => {
    expect(compareAnswer("9.81", "9.8", { allowUnits: false, relTol: 0.01 })).toBe(true);
    expect(compareAnswer("9.81", "9.0", { relTol: 0.01 })).toBe(false);
    expect(compareAnswer("3", "3.0")).toBe(true);
  });

  test("units must match via alias", () => {
    expect(compareAnswer("9.8 m/s", "9.81 m/s", { allowUnits: true })).toBe(true);
    expect(compareAnswer("9.8 m/s", "9.8 m/s2", { allowUnits: true })).toBe(false);
    expect(compareAnswer("10 N", "10 newtons", { allowUnits: true })).toBe(true);
  });

  test("units are lenient when one side omits them", () => {
    expect(compareAnswer("9.81", "9.8 m/s2", { allowUnits: true, relTol: 0.01 })).toBe(true);
    expect(compareAnswer("9.81 m/s2", "9.8", { allowUnits: true, relTol: 0.01 })).toBe(true);
    expect(compareAnswer("9.81", "9.8 blorps", { allowUnits: true, relTol: 0.01 })).toBe(false);
    expect(compareAnswer("9.81", "1.0 m/s2", { allowUnits: true, relTol: 0.01 })).toBe(false);
  });

  test("formulae keep case: CO is not Co", () => {
    expect(compareAnswer("H2SO4", "H₂SO₄", { formula: true })).toBe(true);
    expect(compareAnswer("H2SO4", "H2SO3", { formula: true })).toBe(false);
    expect(compareAnswer("CO", "Co", { formula: true })).toBe(false);
  });

  test("grading uses the question's rule", () => {
    const q: Question = { ...base, expected_answer: "9.81 m/s", grading: { allowUnits: true } };
    expect(gradeDeterministic(q, "9.8 m/s")).toEqual({ kind: "graded", outcome: "correct" });
    expect(gradeDeterministic(q, "9.8 m/s2")).toEqual({ kind: "graded", outcome: "incorrect" });
  });
});
