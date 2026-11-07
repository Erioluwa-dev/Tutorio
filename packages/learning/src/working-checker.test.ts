import { describe, expect, test } from "bun:test";
import type { CompareRule } from "@tutorio/core";
import { buildCheckProgram, createMathChecker, looksLikeMaths } from "./maths-checker";
import { createPyodideRunner, type CodeRunner } from "./sandbox";

// T-010. One sandbox process (Pyodide + SymPy load in several seconds) runs many programs, so each test sends its
// whole table in a single `run` call.
const runner = createPyodideRunner();
const SLOW = 180_000;

interface Case {
  expected: string;
  response: string;
  rule?: CompareRule;
  want: string;
}

const payloadOf = (c: Case): Record<string, unknown> => ({
  expected: c.expected,
  response: c.response,
  ...(c.rule?.form !== undefined && { form: c.rule.form }),
  ...(c.rule?.dp !== undefined && { dp: c.rule.dp }),
  ...(c.rule?.sigfigs !== undefined && { sigfigs: c.rule.sigfigs }),
  ...(c.rule?.allowUnits === true && { allowUnits: true }),
  ...(c.rule?.accepted_answers !== undefined && { accepted: c.rule.accepted_answers }),
});

async function answers(cases: Case[]): Promise<string[]> {
  const results = await runner?.run(cases.map((c) => buildCheckProgram(payloadOf(c))), { sympy: true });
  return (results ?? []).map((r) => (r.ok ? r.stdout.trim() : r.error));
}

const expectCases = async (cases: Case[]): Promise<void> => {
  const got = await answers(cases);
  // Compare as a list of "input => verdict" so a failure names the case.
  expect(cases.map((c, i) => `${c.expected} | ${c.response} | ${JSON.stringify(c.rule ?? {})} => ${got[i] ?? "none"}`)).toEqual(
    cases.map((c) => `${c.expected} | ${c.response} | ${JSON.stringify(c.rule ?? {})} => ${c.want}`),
  );
};

const form = (f: NonNullable<CompareRule["form"]>, extra: CompareRule = {}): CompareRule => ({ form: f, ...extra });

describe("final answer: sets, equations and accepted answers", () => {
  test("answer sets are order-insensitive and accept every common way of writing them", async () => {
    await expectCases([
      { expected: "x = 2 or x = -2", response: "x=2, x=-2", want: "equivalent" },
      { expected: "x = 2 or x = -2", response: "x = -2 or x = 2", want: "equivalent" },
      { expected: "x = 2 or x = -2", response: "{-2, 2}", want: "equivalent" },
      { expected: "x = 2 or x = -2", response: "±2", want: "equivalent" },
      { expected: "x = 2 or x = -2", response: "x = ±2", want: "equivalent" },
      { expected: "x = 2 or x = -2", response: "2 and -2", want: "equivalent" },
      { expected: "x = 2 or x = -2", response: "x=2; x=-2", want: "equivalent" },
      { expected: "±2", response: "2, -2", want: "equivalent" },
      { expected: "1, 2, 3", response: "3, 1, 2, 2", want: "equivalent" },
      { expected: "x = 2 or x = -2", response: "x=2", want: "not_equivalent" },
      { expected: "x = 2 or x = -2", response: "x=2 or x=3", want: "not_equivalent" },
      { expected: "x = 2 or x = -2", response: "x=2, x=-2, x=5", want: "not_equivalent" },
      { expected: "x = 2", response: "y = 2", want: "not_equivalent" },
      { expected: "2", response: "x = 2", want: "equivalent" },
      { expected: "x = 2", response: "2", want: "equivalent" },
      { expected: "1,000", response: "1000", want: "equivalent" },
    ]);
  }, SLOW);

  test("equations are compared by meaning", async () => {
    await expectCases([
      { expected: "y = 2x + 1", response: "2x - y + 1 = 0", want: "equivalent" },
      { expected: "y = 2x + 1", response: "2y = 4x + 2", want: "equivalent" },
      { expected: "y = 2x + 1", response: "y - 1 = 2x", want: "equivalent" },
      { expected: "y = 2x + 1", response: "y = 2x + 2", want: "not_equivalent" },
      { expected: "y = 2x + 1", response: "y = 3x + 1", want: "not_equivalent" },
      { expected: "x^2 = 4", response: "x^2 - 4 = 0", want: "equivalent" },
      { expected: "x^2 = 4", response: "x = ±2", want: "equivalent" },
      { expected: "x^2 = 4", response: "x = 2", want: "not_equivalent" },
      { expected: "3x = 6", response: "x = 2", want: "equivalent" },
      { expected: "2x + 2", response: "x = 2", want: "not_equivalent" },
      { expected: "x = 2", response: "x = 2 = y", want: "unparseable" },
    ]);
  }, SLOW);

  test("accepted answers are tried after the key", async () => {
    await expectCases([
      { expected: "4", response: "2+2", rule: { accepted_answers: ["2+2"] }, want: "equivalent" },
      { expected: "x = 3", response: "{2}", rule: { accepted_answers: ["x = 2", "x = 5"] }, want: "equivalent" },
      { expected: "4", response: "5", rule: { accepted_answers: ["6", "not maths"] }, want: "not_equivalent" },
      { expected: "4", response: "8/2", rule: { accepted_answers: ["x"] }, want: "equivalent" },
    ]);
  }, SLOW);
});

describe("final answer: forms", () => {
  test("expanded, factored and simplified", async () => {
    await expectCases([
      { expected: "2x+2", response: "2x+2", rule: form("expanded"), want: "equivalent" },
      { expected: "2x+2", response: "2(x+1)", rule: form("expanded"), want: "equivalent_wrong_form" },
      { expected: "2x+2", response: "x+x+2", rule: form("expanded"), want: "equivalent_wrong_form" },
      { expected: "x^2+2x+1", response: "(x+1)^2", rule: form("expanded"), want: "equivalent_wrong_form" },
      { expected: "x^2+2x+1", response: "x^2+2x+2", rule: form("expanded"), want: "not_equivalent" },
      { expected: "(x-1)(x+1)", response: "(x+1)(x-1)", rule: form("factored"), want: "equivalent" },
      { expected: "(x-1)(x+1)", response: "x^2-1", rule: form("factored"), want: "equivalent_wrong_form" },
      { expected: "2(x+1)", response: "2x+2", rule: form("factored"), want: "equivalent_wrong_form" },
      { expected: "2(x+1)", response: "(2x+2)", rule: form("factored"), want: "equivalent_wrong_form" },
      { expected: "2(x+1)", response: "(x+1)*2", rule: form("factored"), want: "equivalent" },
      { expected: "x^2+1", response: "x^2+1", rule: form("factored"), want: "equivalent" },
      { expected: "(x-1)(x+1)", response: "(x-1)(x+1)", rule: form("expanded"), want: "equivalent_wrong_form" },
      { expected: "2/3", response: "2/3", rule: form("simplified"), want: "equivalent" },
      { expected: "2/3", response: "4/6", rule: form("simplified"), want: "equivalent_wrong_form" },
      { expected: "2sqrt(2)", response: "2sqrt(2)", rule: form("simplified"), want: "equivalent" },
      { expected: "2sqrt(2)", response: "sqrt(8)", rule: form("simplified"), want: "equivalent_wrong_form" },
      { expected: "x+1", response: "x+x-x+1", rule: form("simplified"), want: "equivalent_wrong_form" },
      { expected: "x+1", response: "(x^2-1)/(x-1)", rule: form("simplified"), want: "equivalent_wrong_form" },
      { expected: "x+1", response: "x+1", rule: form("simplified"), want: "equivalent" },
      { expected: "2x+2", response: "2(x+1)", want: "equivalent" },
    ]);
  }, SLOW);

  test("exact and decimal (places or significant figures)", async () => {
    await expectCases([
      { expected: "1/2", response: "1/2", rule: form("exact"), want: "equivalent" },
      { expected: "1/2", response: "0.5", rule: form("exact"), want: "equivalent_wrong_form" },
      { expected: "sqrt(2)/2", response: "sqrt(2)/2", rule: form("exact"), want: "equivalent" },
      { expected: "sqrt(2)/2", response: "0.71", rule: form("exact"), want: "equivalent_wrong_form" },
      { expected: "sqrt(2)/2", response: "0.72", rule: form("exact"), want: "not_equivalent" },
      { expected: "pi", response: "3.14", rule: form("decimal", { dp: 2 }), want: "equivalent" },
      { expected: "pi", response: "3.142", rule: form("decimal", { dp: 2 }), want: "equivalent_wrong_form" },
      { expected: "pi", response: "3.15", rule: form("decimal", { dp: 2 }), want: "not_equivalent" },
      { expected: "pi", response: "pi", rule: form("decimal", { dp: 2 }), want: "equivalent_wrong_form" },
      { expected: "1/3", response: "0.33", rule: form("decimal", { dp: 2 }), want: "equivalent" },
      { expected: "2.675", response: "2.68", rule: form("decimal", { dp: 2 }), want: "equivalent" },
      { expected: "1/2", response: "0.5", rule: form("decimal", { dp: 1 }), want: "equivalent" },
      { expected: "1/2", response: "1/2", rule: form("decimal", { dp: 1 }), want: "equivalent_wrong_form" },
      { expected: "1/2", response: "0.50", rule: form("decimal", { dp: 1 }), want: "equivalent_wrong_form" },
      { expected: "pi", response: "3.14", rule: form("decimal", { sigfigs: 3 }), want: "equivalent" },
      { expected: "pi", response: "3.1", rule: form("decimal", { sigfigs: 3 }), want: "equivalent_wrong_form" },
      { expected: "1234.5", response: "1230", rule: form("decimal", { sigfigs: 3 }), want: "equivalent" },
      { expected: "0.0123456", response: "0.0123", rule: form("decimal", { sigfigs: 3 }), want: "equivalent" },
      { expected: "1/2 m", response: "0.5 m", rule: form("decimal", { dp: 1, allowUnits: true }), want: "equivalent" },
      { expected: "5 km", response: "5000 m", rule: { allowUnits: true, accepted_answers: ["x"] }, want: "equivalent" },
      // sigfigs alone (the physics templates) stays tolerance-based.
      { expected: "9.81", response: "9.81", rule: { sigfigs: 3 }, want: "equivalent" },
      { expected: "9.81", response: "9.8", rule: { sigfigs: 3 }, want: "not_equivalent" },
    ]);
  }, SLOW);
});

type Step = string;

async function steps(cases: { lines: string[]; final: string; expected: string; rule?: CompareRule }[]): Promise<Step[][]> {
  const programs = cases.map((c) =>
    buildCheckProgram({ mode: "steps", lines: c.lines, finalAnswer: c.final, expected: c.expected, ...(c.rule?.accepted_answers !== undefined && { accepted: c.rule.accepted_answers }) }),
  );
  const results = await runner?.run(programs, { sympy: true });
  return (results ?? []).map((r) => {
    if (!r.ok) return [r.error];
    return (JSON.parse(r.stdout) as { verdict: string; from?: number }[]).map((s) => `${s.verdict.charAt(0)}${String(s.from ?? "")}`);
  });
}

describe("working: each line against the previous one", () => {
  test("valid chains, bad middle steps, unchecked steps, equation chains and other methods", async () => {
    const got = await steps([
      // 0: expression chain, the last line is a slip.
      { lines: ["2(x+1)", "2x+2", "= 2x+2", "2x+3"], final: "2x+3", expected: "2x+2" },
      // 1: equation chain from the brief.
      { lines: ["2x+3=7", "2x=4", "x=2"], final: "x=2", expected: "2" },
      // 2: moving terms around and dividing.
      { lines: ["2x+3=7", "2x=7-3", "x = 4/2", "x=2"], final: "x=2", expected: "2" },
      // 3: a bad middle step is flagged once, later lines that follow it are not.
      { lines: ["2x+3=7", "2x=5", "x=5/2", "x=2.5"], final: "2.5", expected: "2" },
      // 4: a line of prose is unchecked and does not break the chain.
      { lines: ["2x+3=7", "so first I subtract 3", "2x=4", "x=2"], final: "x=2", expected: "2" },
      // 5: a different valid method (factorising) reaching the answer set.
      { lines: ["x^2-4=0", "(x-2)(x+2)=0", "x=2 or x=-2"], final: "x=±2", expected: "x=2 or x=-2" },
      // 6: dropping a root changes the solution set.
      { lines: ["x^2-4=0", "x=2"], final: "x=2", expected: "x=2 or x=-2" },
      // 7: another method: expand and collect.
      { lines: ["(x+1)^2", "x^2+2x+1", "x^2+2x+2"], final: "x^2+2x+2", expected: "x^2+2x+1" },
      // 8: an identity line is fine, a false statement (2*3 = 7) is invalid in itself.
      { lines: ["(x+1)^2 = x^2+2x+1", "2*3 = 7", "x^2+2x+1 = x^2+2x+2"], final: "3", expected: "3" },
      // 9: a jump to the correct final answer is allowed, a jump to a wrong one is not.
      { lines: ["2x+3=7", "x=2"], final: "x=2", expected: "2" },
      { lines: ["2x+3=7", "x=3"], final: "x=3", expected: "2" },
      // 11: blank lines and an equation then an expression are unchecked, not invalid.
      { lines: ["2x+3=7", "", "2x+3", "x=2"], final: "2", expected: "2" },
      // 12: the accepted answers count for the final-answer shortcut.
      { lines: ["2x+3=7", "x=-3"], final: "x=-3", expected: "2", rule: { accepted_answers: ["-3"] } },
    ]);
    expect(got).toEqual([
      ["u", "v1", "v2", "i3"],
      ["u", "v1", "v2"],
      ["u", "v1", "v2", "v3"],
      ["u", "i1", "v2", "v3"],
      ["u", "u", "v1", "v3"],
      ["u", "v1", "v2"],
      ["u", "i1"],
      ["u", "v1", "i2"],
      ["u", "i2", "i3"],
      ["u", "v1"],
      ["u", "i1"],
      ["u", "u", "u", "u"],
      ["u", "v1"],
    ]);
  }, SLOW);

  test("the first step of working is neutral and the working never needs a sandbox to be ignored", async () => {
    const [one] = await steps([{ lines: ["2x+3=7"], final: "x=2", expected: "2" }]);
    expect(one).toEqual(["u"]);
  }, SLOW);
});

describe("working: hostile input", () => {
  test("hostile lines are unchecked or invalid, never executed, and the program still finishes", async () => {
    const hostile = [
      "__import__('os').system('id')",
      "().__class__.__bases__",
      "open('/etc/passwd').read()",
      "x.__class__",
      "lambda: 1",
      "9^9^9^9",
      "10^100000",
      "1e999999999",
      "x = y = z = w",
      "[i for i in range(9)]",
      "=",
      "==",
      "= = =",
      "{{{",
      "1,2,3,4,5,6,7,8,9,10,11,12",
      "x".repeat(500),
      "(".repeat(300),
      "sin",
    ];
    const [got] = await steps([{ lines: ["2x+3=7", ...hostile], final: "x=2", expected: "2" }]);
    expect(got?.[0]).toBe("u");
    // Nothing was judged valid, and the run did not blow up.
    expect(got?.slice(1).filter((s) => s.startsWith("v"))).toEqual([]);
    expect(got).toHaveLength(hostile.length + 1);
  }, SLOW);

  test("through the checker: over 30 lines, over-long lines, prose and a non-maths key never reach the sandbox as text", async () => {
    const checker = createMathChecker(runner);
    const many = Array.from({ length: 45 }, (_, i) => `x=${String(i)}`);
    const got = await checker?.checkWorking?.({ lines: many, finalAnswer: "x=2", expected: "2" });
    expect(got).toHaveLength(30);
    expect(got?.[0]).toEqual({ line: 1, verdict: "unchecked" });
    expect(got?.[1]).toMatchObject({ line: 2, verdict: "invalid", from: 1 });

    const none = await checker?.checkWorking?.({ lines: ["so we subtract", "the answer is two", "x".repeat(300)], finalAnswer: "x=2", expected: "2" });
    expect(none?.map((s) => s.verdict)).toEqual(["unchecked", "unchecked", "unchecked"]);
    const noKey = await checker?.checkWorking?.({ lines: ["x=2", "x=3"], finalAnswer: "x=2", expected: "cat" });
    expect(noKey?.map((s) => s.verdict)).toEqual(["unchecked", "unchecked"]);
  }, SLOW);

  test("pre-filter now lets equations and sets through but still stops code", () => {
    expect(looksLikeMaths("x = 2 or x = -2")).toBe(true);
    expect(looksLikeMaths("{-2, 2}")).toBe(true);
    expect(looksLikeMaths("±2", true)).toBe(true);
    expect(looksLikeMaths("2x - y + 1 = 0", true)).toBe(true);
    expect(looksLikeMaths("x = __import__('os')")).toBe(false);
    expect(looksLikeMaths("x < 2")).toBe(false);
    expect(looksLikeMaths("a;b")).toBe(true);
  });
});

describe("through createMathChecker", () => {
  test("the checker reports wrong form and checks working in one run each", async () => {
    const checker = createMathChecker(runner);
    expect(await checker?.check({ expected: "2x+2", response: "2(x+1)", rule: { form: "expanded" } })).toBe("equivalent_wrong_form");
    expect(await checker?.check({ expected: "x=2 or x=-2", response: "±2", rule: { accepted_answers: ["x=7"] } })).toBe("equivalent");
    const got = await checker?.checkWorking?.({ lines: ["2x+3=7", "2x=4", "x=3"], finalAnswer: "x=3", expected: "2" });
    expect(got).toEqual([
      { line: 1, verdict: "unchecked" },
      { line: 2, verdict: "valid", from: 1 },
      { line: 3, verdict: "invalid", from: 2 },
    ]);
  }, SLOW);

  test("when the sandbox times out, the checker rejects so callers fall back to exact match and unchecked steps", async () => {
    const hang: CodeRunner = { run: () => Promise.resolve([{ ok: false, error: "timed out or crashed" }]) };
    const checker = createMathChecker(hang);
    const check = await checker?.check({ expected: "2x+2", response: "2(x+1)", rule: { form: "factored" } }).then(() => "verdict", () => "rejected");
    expect(check).toBe("rejected");
    const work = await checker?.checkWorking?.({ lines: ["2x+3=7", "x=2"], finalAnswer: "x=2", expected: "2" }).then(() => "steps", () => "rejected");
    expect(work).toBe("rejected");
  });

  test("a run that prints something unexpected is read as unparseable / rejected, never as a verdict", async () => {
    const odd: CodeRunner = { run: () => Promise.resolve([{ ok: true, stdout: "banana" }]) };
    const checker = createMathChecker(odd);
    expect(await checker?.check({ expected: "2", response: "2" })).toBe("unparseable");
    expect(await checker?.checkWorking?.({ lines: ["x=2", "x=2"], finalAnswer: "2", expected: "2" }).then(() => "steps", () => "rejected")).toBe("rejected");
  });
});
