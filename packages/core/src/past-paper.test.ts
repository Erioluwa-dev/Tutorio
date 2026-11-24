import { describe, expect, test } from "bun:test";
import { answerTypeFor, checkItemFields, cleanOptions, fingerprintQuestion, hammingDistance, normalizeItemNumber, normalizeQuestionText, parentNumber, printedAnswerToKey, programInPrompt, sameQuestion, type QuestionPrint } from "./past-paper";

describe("normalizeItemNumber", () => {
  const table: [string, string | null][] = [
    ["Q1 (b)(ii)", "1b(ii)"],
    ["1(a)", "1a"],
    ["1b(i)", "1b(i)"],
    ["Question 2", "2"],
    ["3.", "3"],
    ["4a", "4a"],
    ["1bii", "1b(ii)"],
    ["Q.5 (c)(iii)", "5c(iii)"],
    ["1(a)(i)", "1a(i)"],
    ["  12 (B) ", "12b"],
    ["1.2b", "1.2b"],
    ["No. 7", "7"],
    ["abc", null],
    ["", null],
    ["(a)", null],
    ["1(ab)", null],
    ["1(a)(i)(ii)(iii)", null],
  ];
  for (const [raw, expected] of table) {
    test(`${JSON.stringify(raw)} -> ${JSON.stringify(expected)}`, () => {
      expect(normalizeItemNumber(raw)).toBe(expected);
    });
  }
});

const LONG =
  "A particle moves along a straight line so that its displacement s metres from a fixed point O after t seconds is given by s = 2t^3 - 9t^2 + 12t. Find the velocity of the particle when t = 2, the times at which the particle is instantly at rest, and the total distance travelled by the particle during the first three seconds of its motion.";

describe("fingerprints", () => {
  const print = (text: string, itemType: QuestionPrint["itemType"] = "exact_value", options: string[] = []): QuestionPrint => ({ ...fingerprintQuestion(text, options), itemType });

  test("spacing, case, numbering and punctuation do not change the exact fingerprint", () => {
    const a = fingerprintQuestion("1. Solve  2x+3 = 7 !");
    const b = fingerprintQuestion("solve 2X + 3 = 7");
    expect(a.exact).toBe(b.exact);
    expect(a.exact).toBe(fingerprintQuestion("Q1(a) Solve 2x+3=7?").exact);
  });

  test("option order does not matter, option text does", () => {
    const a = fingerprintQuestion("Which is prime?", ["4", "7", "9"]);
    expect(a.exact).toBe(fingerprintQuestion("Which is prime?", ["9", "4", "7"]).exact);
    expect(a.exact).not.toBe(fingerprintQuestion("Which is prime?", ["4", "8", "9"]).exact);
  });

  test("the normalised form keeps operators and decimals", () => {
    expect(normalizeQuestionText("Find 3.5 + 2x.")).toBe("find 3.5+2x");
    expect(fingerprintQuestion("2x+3").exact).not.toBe(fingerprintQuestion("2x-3").exact);
    expect(fingerprintQuestion("x = 35").exact).not.toBe(fingerprintQuestion("x = 3.5").exact);
  });

  test("a different number is a different question even when the words match", () => {
    const base = "Differentiate the function f(x) = 2x+3 with respect to x and evaluate the result at x = 2 showing your working.";
    expect(sameQuestion(print(base), print(base.replace("2x+3", "2x+5")))).toBe(false);
    expect(sameQuestion(print("Solve 2x+3=7"), print("Solve 2x+5=7"))).toBe(false);
  });

  test("an OCR typo is the same question", () => {
    const base = LONG;
    const typo = base.replace("velocity", "velocitv");
    expect(fingerprintQuestion(base).exact).not.toBe(fingerprintQuestion(typo).exact);
    expect(hammingDistance(fingerprintQuestion(base).simhash, fingerprintQuestion(typo).simhash)).toBeLessThanOrEqual(3);
    expect(sameQuestion(print(base), print(typo))).toBe(true);
  });

  test("the same text with a different item type is not the same question", () => {
    const base = LONG;
    const typo = base.replace("velocity", "velocitv");
    expect(sameQuestion(print(base, "exact_value"), print(typo, "essay"))).toBe(false);
    expect(sameQuestion(print(base, "exact_value"), print(base, "essay"))).toBe(true);
  });

  test("unrelated questions are not the same", () => {
    expect(sameQuestion(print("Define the term entropy and give two examples."), print("State Newton's second law of motion."))).toBe(false);
  });

  test("fingerprints are stable", () => {
    expect(fingerprintQuestion("What is 2 + 2?")).toEqual(fingerprintQuestion("What is 2 + 2?"));
    expect(fingerprintQuestion("What is 2 + 2?").simhash).toMatch(/^[0-9a-f]{16}$/);
  });
});

describe("item fields", () => {
  test("options keep ids a to h once, in order", () => {
    expect(cleanOptions([{ id: "A", text: " one " }, { id: "(b)", text: "two" }, { id: "b", text: "dup" }, { id: "z", text: "x" }, { id: "c", text: "" }])).toEqual([
      { id: "a", text: "one" },
      { id: "b", text: "two" },
    ]);
  });

  test("checks: prompt 1 to 4,000 characters, marks in (0, 100], mcq needs 2 to 8 options", () => {
    const base = { itemType: "short_answer" as const, prompt: "Why?", marks: 5, options: [] };
    expect(checkItemFields(base)).toEqual({ ok: true, prompt: "Why?", marks: 5, options: [] });
    expect(checkItemFields({ ...base, prompt: " " })).toEqual({ ok: false, error: "empty_prompt" });
    expect(checkItemFields({ ...base, prompt: "x".repeat(4001) })).toEqual({ ok: false, error: "prompt_too_long" });
    expect(checkItemFields({ ...base, prompt: "x".repeat(4000) }).ok).toBe(true);
    for (const marks of [0, -1, 100.5, Number.NaN]) expect(checkItemFields({ ...base, marks })).toMatchObject({ ok: true, marks: null });
    expect(checkItemFields({ ...base, marks: 100 })).toMatchObject({ marks: 100 });
    expect(checkItemFields({ ...base, itemType: "mcq", options: [{ id: "a", text: "only" }] })).toEqual({ ok: false, error: "too_few_options" });
    expect(checkItemFields({ ...base, options: [{ id: "a", text: "ignored for a written answer" }] })).toMatchObject({ options: [] });
  });

  test("answer types and parents", () => {
    expect(answerTypeFor("mcq", false)).toBe("multiple_choice");
    expect(answerTypeFor("calculation", false)).toBe("exact_value");
    expect(answerTypeFor("essay", false)).toBe("free_text");
    expect(answerTypeFor("code", false)).toBe("code");
    expect(answerTypeFor("code", true)).toBe("exact_value");
    expect(programInPrompt("What prints?\n\n```python\nprint(1)\n```")).toBe(true);
    expect(programInPrompt("Write a program")).toBe(false);
    expect(parentNumber("1b(ii)")).toBe("1b");
    expect(parentNumber("1b")).toBe("1");
    expect(parentNumber("1")).toBeNull();
  });

  test("a printed answer is one proposed answer, or up to 6 marking points for an open item", () => {
    expect(printedAnswerToKey("closed", " 42 ", 2)).toEqual({ kind: "answer", answer: "42" });
    expect(printedAnswerToKey("closed", "  ", 2)).toBeNull();
    const open = printedAnswerToKey("open", "1. a collection\n2. of distinct objects\n- third\n\n4 four\n5 five\n6 six\n7 seven", 6);
    expect(open?.kind === "marking" && open.scheme.points.map((p) => p.id)).toEqual(["p1", "p2", "p3", "p4", "p5", "p6"]);
    expect(open?.kind === "marking" && open.scheme.points[0]).toEqual({ id: "p1", description: "a collection", marks: 1 });
  });
});
