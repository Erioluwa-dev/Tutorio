import { describe, expect, test } from "bun:test";
import { GenerationContextSchema } from "./curriculum";
import { courseIsC, DOMAINS, draftProblems, isFactual, isQuantitative, NEW_DOMAINS, type QuestionDraft } from "./generation";

const base: QuestionDraft = {
  kind: "multiple_choice",
  prompt: "Which of these is system software?",
  options: [
    { id: "a", text: "A word processor" },
    { id: "b", text: "An operating system" },
    { id: "c", text: "A spreadsheet" },
  ],
  answer: "b",
  rubric: null,
  hints: ["Think about what manages the hardware."],
  difficulty: 2,
  is_transfer: false,
  wrong_answer_misconceptions: [],
  run_code: "",
};

describe("the new domains (E-016)", () => {
  test("DOMAINS lists them, and they are factual, not quantitative", () => {
    for (const d of NEW_DOMAINS) {
      expect(DOMAINS).toContain(d);
      expect(isFactual(d)).toBe(true);
      expect(isQuantitative(d)).toBe(false);
    }
    expect(isFactual("math")).toBe(false);
    expect(isFactual("other")).toBe(false);
  });

  test("a stored course can carry any of them", () => {
    for (const domain of NEW_DOMAINS) expect(GenerationContextSchema.safeParse({ domain, topic: "t", goal: "exam", level: "beginner" }).success).toBe(true);
    expect(GenerationContextSchema.safeParse({ domain: "other", topic: "t", goal: "exam", level: "beginner" }).success).toBe(false);
  });

  test("factual drafts: multiple choice and short exact answers pass; there is no numeric-only rule", () => {
    for (const domain of NEW_DOMAINS) {
      expect(draftProblems(base, domain)).toEqual([]);
      expect(draftProblems({ ...base, kind: "exact_value", options: [], answer: "RAM" }, domain)).toEqual([]);
    }
    // The same text answer is refused where answers are numbers.
    expect(draftProblems({ ...base, kind: "exact_value", options: [], answer: "RAM" }, "math")).toContain("a numeric exact answer must be a plain number");
  });

  test("factual drafts still need a single-token exact answer, and cannot carry a program to run", () => {
    expect(draftProblems({ ...base, kind: "exact_value", options: [], answer: "random access memory" }, "computing")).toContain("exact answer must be a single token");
    expect(draftProblems({ ...base, run_code: "print('b')" }, "computing")).toContain("only programming and maths questions can be run");
    expect(draftProblems({ ...base, run_code: "print('b')", run_language: "c" }, "communication")).toContain("only programming questions can run C");
  });

  test("a course is taught in C when its topic says so", () => {
    expect(courseIsC("LAG-CSC103 Fundamentals of Programming (C)")).toBe(true);
    expect(courseIsC("pointers in C")).toBe(true);
    expect(courseIsC("CSC106 Introduction to Computer Programming (Python and C)")).toBe(false);
    expect(courseIsC("Python for loops")).toBe(false);
  });
});
