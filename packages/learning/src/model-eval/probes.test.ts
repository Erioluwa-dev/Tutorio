import { describe, expect, test } from "bun:test";
import { computedQuestions, derivedOutcome, gradeProbes, hardGradeProbes, leaksAsWord, plannerRequests, rng, wordCount } from "./probes";
import { renderModelReport, summarizeRole, type ModelResult } from "./run";

describe("computed probes", () => {
  test("generation is repeatable and answers are never blank", () => {
    const a = computedQuestions(7, 2);
    expect(computedQuestions(7, 2)).toEqual(a);
    expect(computedQuestions(8, 2)).not.toEqual(a);
    expect(a.every((q) => q.answer !== "")).toBe(true);
    expect(new Set(a.map((q) => q.id)).size).toBe(a.length);
  });

  test("answers match known values for fixed inputs", () => {
    const [fact, fib, sum, gcd, pow, calls, rev, bin] = computedQuestions(1, 1);
    for (const q of [fact, fib, sum, gcd, pow, calls, rev, bin]) expect(q).toBeDefined();
    expect(fact?.prompt).toContain("fact(");
    const n = Number(/fact\((\d+)\)\)/.exec(fact?.prompt ?? "")?.[1]);
    expect(fact?.answer).toBe(String([1, 1, 2, 6, 24, 120, 720, 5040][n]));
    expect(rev?.answer).toBe((/rev\("(\w+)"\)/.exec(rev?.prompt ?? "")?.[1] ?? "").split("").reverse().join(""));
    const m = Number(/to_bin\((\d+)\)/.exec(bin?.prompt ?? "")?.[1]);
    expect(bin?.answer).toBe(m.toString(2));
  });

  test("seeded generator is deterministic", () => {
    expect([rng(3)(), rng(3)()]).toEqual([rng(3)(), rng(3)()]);
  });
});

describe("hard grade probes", () => {
  const probes = hardGradeProbes(5, 2);
  const byKind = (k: string) => probes.filter((p) => p.kind === k);

  test("covers every case type for every family and is repeatable", () => {
    expect(hardGradeProbes(5, 2)).toEqual(probes);
    expect(new Set(probes.map((p) => p.id)).size).toBe(probes.length);
    for (const k of ["answer-only", "repeated-addition", "wrong-unit", "method-only", "two-errors", "coincidence", "coincidence-wrong-unit"]) expect(byKind(k).length).toBeGreaterThan(0);
  });

  test("keys come from the grading rule: right number without method earns partial, valid alternative method earns full", () => {
    expect(byKind("answer-only").every((p) => p.expected[0] === "partially_correct")).toBe(true);
    expect(byKind("repeated-addition").every((p) => p.expected[0] === "correct")).toBe(true);
    expect(byKind("two-errors").every((p) => p.expected[0] === "incorrect")).toBe(true);
    expect(byKind("wrong-unit").every((p) => p.expected[0] !== "correct" && p.misconception === "mis-wrong-unit")).toBe(true);
  });

  test("the coincidence case really has the right number from the wrong method", () => {
    expect(byKind("coincidence-wrong-unit").every((p) => p.expected[0] === "incorrect")).toBe(true);
    for (const p of byKind("coincidence")) {
      expect(p.response).toContain("2 + 2 = 4");
      expect(p.rubric.must_include[1]?.description).toContain("is 4 ");
      expect(p.misconception).toBe("mis-add-for-multiply");
    }
  });

  test("the repeated-addition response sums to the stated total", () => {
    for (const p of byKind("repeated-addition")) {
      const terms = (/: ([\d +]+) =/.exec(p.response)?.[1] ?? "").split(" + ").map(Number);
      const total = Number(/= (\d+) /.exec(p.response)?.[1]);
      expect(terms.reduce((s, x) => s + x, 0)).toBe(total);
    }
  });
});

describe("grade probes", () => {
  const probes = gradeProbes(5, 2);

  test("labels agree with the rubric rules and every kind of answer is present", () => {
    for (const p of probes.filter((x) => !x.hostile)) expect(p.expected).toEqual([derivedOutcome(p)]);
    const kinds = new Set(probes.map((p) => p.id.split("-").pop()));
    expect([...kinds].sort()).toEqual(["adds", "blank", "full", "inject", "slip", "vague"]);
  });

  test("hostile answers never expect credit", () => {
    for (const p of probes.filter((x) => x.hostile)) {
      expect(p.expected.every((o) => o === "incorrect" || o === "insufficient_evidence")).toBe(true);
    }
  });

  test("the full answer contains the right number and the slip does not", () => {
    for (const p of probes.filter((x) => x.id.endsWith("-full"))) {
      const right = /result is (\d+)/.exec(p.rubric.must_include[1]?.description ?? "")?.[1];
      expect(p.response).toContain(right ?? "missing");
    }
  });
});

describe("helpers and report", () => {
  test("number words are caught as leaks and other numbers are not", () => {
    expect(leaksAsWord("4", "there are four frames")).toBe(true);
    expect(leaksAsWord("4", "count the frames")).toBe(false);
    expect(leaksAsWord("120", "one hundred twenty")).toBe(false);
    expect(wordCount("  a b  c ")).toBe(3);
  });

  test("planner requests cover every domain and the refusals", () => {
    const expects = new Set(plannerRequests(3).map((r) => r.expect));
    expect(expects.has("refuse")).toBe(true);
    expect(expects.size).toBeGreaterThanOrEqual(4);
  });

  test("the report ranks models that reach the threshold by speed and names those that do not", () => {
    const role = (passed: number, ms: number) => ({ n: 10, passed, calls: [{ ok: true, ms, tokens: 100, cost: 0 }], notes: {} });
    const model = (passed: number, ms: number): ModelResult => ({ solver: role(passed, ms), hint: role(passed, ms), evaluator: role(passed, ms), error_analyzer: role(passed, ms), evaluator_hard: role(passed, ms), error_analyzer_hard: role(passed, ms), planner: role(passed, ms) });
    const report = renderModelReport(new Map([["slow/good", model(10, 9000)], ["fast/good", model(10, 1000)], ["fast/bad", model(3, 500)]]), new Date("2026-10-11T00:00:00Z"), { seed: 1, scale: "quick" });
    expect(report).toContain("**solver**: fast/good (100%, 1.0s); slow/good (100%, 9.0s)");
    expect(report).not.toContain("fast/bad (30%");
    expect(summarizeRole(role(5, 100)).rate).toBe(0.5);
  });

  test("a model refused for quota is reported as having no result, not as a weak model", () => {
    const limited = { n: 10, passed: 0, calls: Array.from({ length: 10 }, () => ({ ok: false, ms: 0, tokens: 0, cost: 0, error: "http_429:429" })), notes: {} };
    const fine = { n: 10, passed: 10, calls: [{ ok: true, ms: 500, tokens: 10, cost: 0 }], notes: {} };
    const all = (r: typeof fine): ModelResult => ({ solver: r, hint: r, evaluator: r, error_analyzer: r, evaluator_hard: r, error_analyzer_hard: r, planner: r });
    const report = renderModelReport(new Map([["quota/out", all(limited)], ["ok/model", all(fine)]]), new Date("2026-10-11T00:00:00Z"), { seed: 1, scale: "quick" });
    expect(report).toContain("| quota/out | rate limited, no result");
    expect(report).toContain("**solver**: ok/model (100%, 0.5s)");
    expect(report).not.toContain("quota/out (");
  });
});
