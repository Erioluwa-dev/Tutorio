import { describe, expect, test } from "bun:test";
import type { Question } from "@tutorio/core";
import { leaksAnswer } from "./checks";

const exact = (answer: string): Question => ({
  id: "q",
  concept_ids: ["c"],
  variant_group: "g",
  difficulty: 1,
  answer_type: "exact_value",
  prompt: "p",
  expected_answer: answer,
  is_transfer: false,
  source: "authored",
});

describe("leaksAnswer", () => {
  test("catches single-digit answers as whole tokens", () => {
    expect(leaksAnswer(exact("5"), "So the answer is 5.")).toBe(true);
    expect(leaksAnswer(exact("0"), "It returns 0 here")).toBe(true);
  });

  test("ignores digits inside other numbers or identifiers", () => {
    expect(leaksAnswer(exact("5"), "Try it with 15 or x5 first.")).toBe(false);
    expect(leaksAnswer(exact("1"), "Call f(n - 2) and compare.")).toBe(false);
  });

  test("short words match case-insensitively; longer answers match as substrings", () => {
    expect(leaksAnswer(exact("cba"), "You get CBA back")).toBe(true);
    expect(leaksAnswer(exact("None"), "it gives back none")).toBe(true);
    expect(leaksAnswer(exact("a end"), "the last line is a end")).toBe(true);
  });
});
