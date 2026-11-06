import { describe, expect, test } from "bun:test";
import type { CompareRule, MathVerdict } from "@tutorio/core";
import { buildCheckProgram, createMathChecker, looksLikeMaths } from "./maths-checker";
import { createPyodideRunner, type CodeRunner } from "./sandbox";

// Real Pyodide + SymPy in a real child process: each check loads both (several seconds), so cases are few and batched.
const runner = createPyodideRunner();
const checker = createMathChecker(runner);
const SLOW = 120_000;

async function verdicts(cases: { expected: string; response: string; rule?: CompareRule }[]): Promise<MathVerdict[]> {
  // A few at a time: every check starts its own Pyodide + SymPy process.
  const out: MathVerdict[] = [];
  for (let i = 0; i < cases.length; i += 4) {
    out.push(...(await Promise.all(cases.slice(i, i + 4).map((c) => checker?.check(c) ?? Promise.resolve("unparseable" as const)))));
  }
  return out;
}

describe("maths checker (SymPy in the sandbox)", () => {
  test("is available in this environment", () => {
    expect(checker).not.toBeNull();
  });

  test("equivalent forms are equivalent, different values are not", async () => {
    const got = await verdicts([
      { expected: "2x+2", response: "2(x+1)" },
      { expected: "0.5", response: "1/2" },
      { expected: "(x+1)^2", response: "x^2 + 2x + 1" },
      { expected: "sqrt(8)", response: "2*sqrt(2)" },
      { expected: "x^2-1", response: "(x-1)(x+1)" },
      { expected: "2x+2", response: "2x+3" },
      { expected: "1/3", response: "0.5" },
      { expected: "x+1", response: "y+1" },
    ]);
    expect(got).toEqual([
      "equivalent", "equivalent", "equivalent", "equivalent", "equivalent",
      "not_equivalent", "not_equivalent", "not_equivalent",
    ]);
  }, SLOW);

  test("units are converted when the question has a unit", async () => {
    const units = { allowUnits: true } as const;
    const got = await verdicts([
      { expected: "5 km", response: "5000 m", rule: units },
      { expected: "2.5 kg", response: "2500 g", rule: units },
      { expected: "9.8 m/s^2", response: "9.8 m s^-2", rule: units },
      { expected: "36 km/h", response: "10 m/s", rule: units },
      { expected: "5 km", response: "5 kg", rule: units },
      { expected: "5 km", response: "4000 m", rule: units },
      { expected: "5 km", response: "5 parsecs", rule: units },
      { expected: "1/2 m", response: "0.5 m", rule: units },
    ]);
    expect(got).toEqual([
      "equivalent", "equivalent", "equivalent", "equivalent",
      "not_equivalent", "not_equivalent", "unparseable", "equivalent",
    ]);
  }, SLOW);

  test("unparseable input is reported, never raised", async () => {
    const got = await verdicts([
      { expected: "2x+2", response: "2x+" },
      { expected: "2x+2", response: "((x" },
      { expected: "2x+2", response: "1/0" },
      { expected: "2x+2", response: "2x+2".padEnd(500, "+1") },
      { expected: "2x+2", response: "sin x" },
    ]);
    expect(got).toEqual(Array.from({ length: 5 }, () => "unparseable"));
  }, SLOW);

  test("malicious input is rejected as unparseable and nothing runs", async () => {
    const got = await verdicts([
      { expected: "2x+2", response: "__import__('os').system('id')" },
      { expected: "2x+2", response: "().__class__.__bases__" },
      { expected: "2x+2", response: "open('/etc/passwd').read()" },
      { expected: "2x+2", response: "x.__class__" },
      { expected: "2x+2", response: "lambda: 1" },
      { expected: "2x+2", response: "9^9^9^9" },
      { expected: "2x+2", response: "10^100000" },
      { expected: "2x+2", response: "[i for i in range(9)]" },
      { expected: "__import__('os')", response: "2x+2" },
    ]);
    expect(got).toEqual(Array.from({ length: 9 }, () => "unparseable"));
  }, SLOW);

  test("the Python side rejects hostile text on its own, without the pre-filter", async () => {
    const hostile = [
      "__import__('os').system('id')",
      "().__class__.__bases__[0].__subclasses__()",
      "x.__class__",
      "open('/etc/passwd').read()",
      "lambda: 1",
      "x = y = 2",
      "x = __import__('os')",
      "{__import__('os')}, 2",
      "1,2,3,4,5,6,7,8,9,10,11,12",
      "9^9^9^9",
      "10^100000",
      "[i for i in range(9)]",
      "sin",
      "E.__init__",
      "1e999999999",
    ];
    const results = await runner?.run(hostile.map((response) => buildCheckProgram({ expected: "2x+2", response })), { sympy: true });
    expect(results?.map((r) => (r.ok ? r.stdout.trim() : r.error))).toEqual(hostile.map(() => "unparseable"));
  }, SLOW);

  test("pre-filter keeps words and sentences out of the sandbox", () => {
    expect(looksLikeMaths("2(x+1)")).toBe(true);
    expect(looksLikeMaths("5 kilograms")).toBe(false);
    expect(looksLikeMaths("the answer is 4")).toBe(false);
    expect(looksLikeMaths("cat", true)).toBe(false);
    expect(looksLikeMaths("__import__('os')")).toBe(false);
    expect(looksLikeMaths("x".repeat(201))).toBe(false);
    expect(looksLikeMaths("3 metres", true)).toBe(true);
  });

  test("a hung expression fails as a timeout the caller can handle", async () => {
    const hang: CodeRunner = {
      run: () => Promise.resolve([{ ok: false, error: "timed out or crashed" }]),
    };
    const outcome = await createMathChecker(hang)?.check({ expected: "2x+2", response: "2(x+1)" }).then(() => "verdict", () => "rejected");
    expect(outcome).toBe("rejected");
  });

  test("the real sandbox kills a runaway program that asks for SymPy", async () => {
    const results = await runner?.run(["import sympy\nwhile True:\n    pass"], { sympy: true });
    expect(results).toEqual([{ ok: false, error: "timed out or crashed" }]);
  }, SLOW);

  test("without a sandbox there is no checker", () => {
    expect(createMathChecker(null)).toBeNull();
  });
});
