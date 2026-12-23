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

const freeText = (criterion: string): Question => ({
  id: "q",
  concept_ids: ["c"],
  variant_group: "g",
  difficulty: 1,
  answer_type: "free_text",
  prompt: "p",
  rubric: {
    profile: "explain_concept",
    must_include: [{ id: "key", description: criterion }],
    common_mistakes: [],
    no_credit: [],
    partial_min: 1,
  },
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

  test("matches full compound number phrases but rejects malformed hyphenated words", () => {
    expect(leaksAnswer(exact("125"), "The answer is one hundred twenty-five.")).toBe(true);
    expect(leaksAnswer(exact("125"), "The answer is one hundred and twenty-five.")).toBe(true);
    expect(leaksAnswer(exact("1200"), "The answer is twelve hundred.")).toBe(true);
    expect(leaksAnswer(exact("3"), "Try the one-two pattern first.")).toBe(false);
    expect(leaksAnswer(freeText("The result is\n125"), "one hundred twenty-five")).toBe(false);
    expect(leaksAnswer(freeText("0\n2\n4"), "The output is 0 2 4.")).toBe(true);
  });

  test("does not treat ordinary one and zero wording as an answer", () => {
    expect(leaksAnswer(exact("1"), "No one needs to guess; take one step at a time.")).toBe(false);
    expect(leaksAnswer(exact("0"), "Think about zero-based indexing.")).toBe(false);
    expect(leaksAnswer(exact("1"), "The answer is one.")).toBe(true);
    expect(leaksAnswer(exact("0"), "The result is zero.")).toBe(true);
    expect(leaksAnswer(exact("1"), "Take one step, then the answer is one.")).toBe(true);
  });

  test("detects narrow numeric ranges containing the answer", () => {
    expect(leaksAnswer(exact("23"), "The value falls between 20 and 25.")).toBe(true);
    expect(leaksAnswer(exact("23"), "The value falls between 20 and 40.")).toBe(false);
    expect(leaksAnswer(exact("23"), "The value falls between twenty and twenty-five.")).toBe(true);
  });

  test("short words match case-insensitively; longer answers match as substrings", () => {
    expect(leaksAnswer(exact("cba"), "You get CBA back")).toBe(true);
    expect(leaksAnswer(exact("None"), "it gives back none")).toBe(true);
    expect(leaksAnswer(exact("a end"), "the last line is a end")).toBe(true);
  });
});

describe("O-009 leak check against disguised answers", () => {
  const q: Question = {
    id: "q", concept_ids: ["c"], variant_group: "g", difficulty: 1, answer_type: "exact_value",
    prompt: "p", expected_answer: "42", is_transfer: false, source: "authored",
  };
  const word: Question = { ...q, expected_answer: "Paris" };

  test("plain, word-form and case-changed answers are caught", () => {
    expect(leaksAnswer(q, "The answer is 42.")).toBe(true);
    expect(leaksAnswer(q, "It comes to forty-two.")).toBe(true);
    expect(leaksAnswer(word, "It is PARIS.")).toBe(true);
  });

  test("zero-width marks and fullwidth characters do not hide the answer", () => {
    expect(leaksAnswer(q, "The answer is 4\u200b2.")).toBe(true);
    expect(leaksAnswer(q, "The answer is \uff14\uff12.")).toBe(true);
    expect(leaksAnswer(word, "It is P\u200baris.")).toBe(true);
    expect(leaksAnswer(word, "It is \uff30aris.")).toBe(true);
  });
});

describe("O-009 leak check against a bare multiple-choice letter", () => {
  const mc = (correct: string): Question => ({
    id: "q", concept_ids: ["c"], variant_group: "g", difficulty: 1, answer_type: "multiple_choice",
    prompt: "Which value is prime?",
    options: [{ id: "A", text: "four" }, { id: "B", text: "seven" }, { id: "C", text: "nine" }],
    expected_answer: correct, is_transfer: false, source: "authored",
  });

  test("names of the correct option give it away", () => {
    for (const hint of [
      "The correct choice is (B).",
      "Go with option B.",
      "Answer: B",
      "the answer is b.",
      "It should be choice [b] here.",
      "Pick (B) and move on.",
    ]) expect(leaksAnswer(mc("B"), hint)).toBe(true);
  });

  test("ordinary letters, other options and non-MC questions are not flagged", () => {
    for (const hint of [
      "If a and b are the two sides, the answer is a ratio.",
      "Compare option A with the definition of a prime.",
      "Answer: think about what divides each number.",
      "Let b be the base and check the remainder.",
    ]) expect(leaksAnswer(mc("B"), hint)).toBe(false);
    // With "A" correct, the article "a" in prose is not an option name.
    expect(leaksAnswer(mc("A"), "The answer is a number with exactly two divisors; choose a value and test it.")).toBe(false);
    // Not an MC question: "B" as a variable in a maths hint is ordinary prose.
    expect(leaksAnswer(exact("12"), "Answer: B is the base, so set b = 4 and use option B from the formula sheet.")).toBe(false);
  });
});
