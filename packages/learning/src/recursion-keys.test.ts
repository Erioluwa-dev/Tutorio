import { describe, expect, test } from "bun:test";
import { recursionCurriculum } from "@tutorio/content";
import type { Question } from "@tutorio/core";
import { createMathChecker } from "./maths-checker";
import { createPyodideRunner } from "./sandbox";

/**
 * C-001 / Q-004 pre-check: every recursion key that can be checked mechanically is recomputed here, independently of
 * the author's verify scripts, by running the question's own code in the Pyodide sandbox (and SymPy for the one
 * arithmetic key). This does not review anything: wording, fairness and the free-text rubrics stay with a person.
 */
const runner = createPyodideRunner();
const checker = createMathChecker(runner);
const SLOW = 120_000;

const RECURSION = "!RecursionError";
const ERROR = "!Error";

function codeOf(q: Question): string {
  const m = /```python\n([\s\S]*?)\n```/.exec(q.prompt);
  if (m?.[1] === undefined) throw new Error(`${q.id} has no code block`);
  return m[1];
}

/** Runs code in a fresh namespace; a RecursionError or any other exception is printed as a marker, not raised. */
function guard(code: string, after = ""): string {
  return [
    "_ns = {}",
    "try:",
    `    exec(compile(${JSON.stringify(code + "\n" + after)}, "<q>", "exec"), _ns)`,
    "except RecursionError:",
    `    print(${JSON.stringify(RECURSION)})`,
    "except Exception:",
    `    print(${JSON.stringify(ERROR)})`,
    // The sandbox does not flush Python's stdout between programs, so output with no final newline would leak into the next one.
    "import sys",
    "sys.stdout.flush()",
  ].join("\n");
}

const lines = (out: string): string[] => out.split("\n").filter((l) => l !== "");
const optionIds = (q: Question): string[] => (q.options ?? []).map((o) => o.id);
const optionText = (q: Question, id: string): string => q.options?.find((o) => o.id === id)?.text ?? "";
/** The option whose text satisfies the predicate; several or none is reported as such so the test fails visibly. */
function pick(q: Question, ok: (text: string) => boolean): string {
  const hits = optionIds(q).filter((id) => ok(optionText(q, id)));
  return hits.length === 1 ? (hits[0] ?? "") : `options:${hits.join("|") || "none"}`;
}

/** A probe turns a question into programs and its run outputs into the derived key. */
interface Probe {
  programs: (q: Question) => string[];
  derive: (outs: string[], q: Question) => string;
  how: string;
}

const printed: Probe = { programs: (q) => [guard(codeOf(q))], derive: ([o]) => (o ?? "").trim(), how: "ran it, compared stdout" };
const nthLine = (n: number | "last"): Probe => ({
  programs: (q) => [guard(codeOf(q))],
  derive: ([o]) => {
    const ls = lines(o ?? "");
    return (n === "last" ? ls[ls.length - 1] : ls[n - 1]) ?? "";
  },
  how: `ran it, took line ${String(n)}`,
});
const variable = (name: string): Probe => ({
  programs: (q) => [guard(codeOf(q), `print(${name})`)],
  derive: ([o]) => lines(o ?? "").at(-1) ?? "",
  how: `ran it, printed ${name} last`,
});
const countLines = (text: string): Probe => ({
  programs: (q) => [guard(codeOf(q))],
  derive: ([o]) => String(lines(o ?? "").filter((l) => l === text).length),
  how: `ran it, counted "${text}" lines`,
});
/** Wraps `fn` in a counting wrapper; the recursive calls go through the global name, so each one is counted. */
const callCount = (fn: string, call: string): Probe => ({
  programs: (q) => [
    guard(codeOf(q), [`_orig = ${fn}`, "_n = 0", `def ${fn}(*a):`, "    global _n", "    _n += 1", "    return _orig(*a)", call, "print(_n)"].join("\n")),
  ],
  derive: ([o]) => (o ?? "").trim(),
  how: `wrapped ${fn} in a call counter, ran ${call}`,
});
const PROFILE = (names: string[]): string =>
  [
    "import sys",
    "_d = 0",
    "_m = 0",
    "_ret = []",
    "def _p(frame, event, arg):",
    "    global _d, _m",
    `    if frame.f_code.co_name in ${JSON.stringify(names)}:`,
    "        if event == 'call':",
    "            _d += 1",
    "            _m = max(_m, _d)",
    "        elif event == 'return':",
    "            _d -= 1",
    "            _ret.append(frame.f_code.co_name)",
    "sys.setprofile(_p)",
  ].join("\n");
/** Peak number of live frames of the named functions, measured with sys.setprofile. */
const peakFrames = (names: string[]): Probe => ({
  programs: (q) => [guard(`${PROFILE(names)}\n${codeOf(q)}`, "sys.setprofile(None)\nprint(_m)")],
  derive: ([o]) => (o ?? "").trim(),
  how: `sys.setprofile peak depth of ${names.join(",")}`,
});
/** Substitutes each option into the blank; the key is the one option that prints what the `# should print` comment says. */
const fillBlank: Probe = {
  programs: (q) => optionIds(q).map((id) => guard(codeOf(q).replace("____", optionText(q, id)))),
  derive: (outs, q) => {
    const want = /# should print (\S+)/.exec(codeOf(q))?.[1] ?? "";
    const hits = optionIds(q).filter((_, i) => (outs[i] ?? "").trim() === want);
    return hits.length === 1 ? (hits[0] ?? "") : `options:${hits.join("|") || "none"}`;
  },
  how: "substituted every option into the blank, ran each",
};
/** Behaviour questions: run the code and pick the option that describes what happened. */
const behaviour = (match: (out: string) => (text: string) => boolean): Probe => ({
  programs: (q) => [guard(codeOf(q))],
  derive: ([o], q) => pick(q, match((o ?? "").trim())),
  how: "ran it, matched the outcome to the options",
});
const recursesForever = (out: string) => (text: string) => (out.endsWith(RECURSION) ? text.includes("RecursionError") : false);

const PROBES: Record<string, Probe> = {
  "fn-return-1": printed,
  "fn-return-2": variable("result"),
  "fn-none-1": variable("x"),
  "fn-none-2": behaviour((out) => (text) => text === out),
  "fn-transfer-1": printed,
  "fn-args-1": printed,
  "fn-scope-1": printed,
  "fn-early-1": printed,
  "fn-define-1": countLines("hey"),
  "fn-transfer-pricing-1": printed,
  "cs-frames-1": peakFrames(["a", "b", "c"]),
  "cs-local-1": printed,
  "cs-order-1": {
    programs: (q) => [guard(`${PROFILE(["a", "b", "c"])}\n${codeOf(q)}`, "sys.setprofile(None)\nprint(_ret[0])")],
    derive: ([o], q) => pick(q, (text) => text === `${(o ?? "").trim()}()`),
    how: "sys.setprofile, first function to return",
  },
  "cs-order-2": nthLine("last"),
  "cs-peak": peakFrames(["countdown"]),
  "cs-sequential-1": peakFrames(["run", "a", "b"]),
  "cs-param-1": printed,
  "cs-below-1": {
    programs: (q) => [
      ["import traceback", "try:", `    exec(compile(${JSON.stringify(codeOf(q))}, "<q>", "exec"), {})`, "except ZeroDivisionError as e:", "    names = [f.name for f in traceback.extract_tb(e.__traceback__)]", "    print(names[names.index('log') - 1])"].join("\n"),
    ],
    derive: ([o], q) => pick(q, (text) => text === (o ?? "").trim()),
    how: "ran it, read the traceback frame below log",
  },
  "cs-transfer-undo-1": printed,
  "bc-missing-1": behaviour(recursesForever),
  "bc-missing-2": behaviour(recursesForever),
  "bc-value-1": exactBlank(),
  "bc-value-2": exactBlank(),
  "bc-transfer-1": behaviour(recursesForever),
  "bc-which-1": printed,
  "bc-late-1": behaviour(recursesForever),
  "bc-condition-1": fillBlank,
  "bc-transfer-search-1": printed,
  "rc-eval-1": printed,
  "rc-progress-1": {
    programs: (q) => optionIds(q).map((id) => guard(`def total(n):\n    if n <= 0:\n        return 0\n    return n + ${optionText(q, id)}\n\nprint(total(5))`)),
    derive: (outs, q) => {
      const ends = optionIds(q).filter((_, i) => !(outs[i] ?? "").includes(RECURSION));
      return ends.length === 1 ? (ends[0] ?? "") : `options:${ends.join("|") || "none"}`;
    },
    how: "built total(n) with each option as the recursive call, ran total(5); only one terminates",
  },
  "rc-fill-1": fillBlank,
  "rc-fill-2": fillBlank,
  "rc-transfer-1": {
    programs: (q) => optionIds(q).map((id) => guard(codeOf(q).replace("____", optionText(q, id)), "print(all(is_even(n) == (n % 2 == 0) for n in range(12)))")),
    derive: (outs, q) => {
      const ok = optionIds(q).filter((_, i) => (outs[i] ?? "").trim() === "True");
      return ok.length === 1 ? (ok[0] ?? "") : `options:${ok.join("|") || "none"}`;
    },
    how: "substituted each option, compared is_even(n) with n % 2 == 0 for n in 0..11",
  },
  "rc-combine-1": fillBlank,
  "rc-halve-1": printed,
  "rc-transfer-pal-1": fillBlank,
  "tr-unwind-1": printed,
  "tr-unwind-2": printed,
  "tr-order-1": nthLine(1),
  "tr-order-2": nthLine(3),
  "tr-transfer-1": printed,
  "tr-accum-1": printed,
  "tr-branch-1": printed,
  "tr-discard-1": printed,
  "tr-mutual-1": printed,
  "tr-transfer-bin-1": printed,
  "tree-value-1": printed,
  "tree-calls-1": callCount("fib", "fib(4)"),
  "tree-calls-2": {
    programs: (q) => [guard(codeOf(q), callCountLoop)],
    derive: ([o], q) => {
      const ratios = lines(o ?? "").map(Number);
      const spread = Math.max(...ratios) - Math.min(...ratios);
      // A constant ratio above 1 between consecutive n is exponential growth; linear and quadratic ratios fall towards 1.
      return ratios.length > 0 && spread < 0.01 && Math.min(...ratios) > 1.5 ? pick(q, (text) => text.startsWith("Exponentially")) : "not exponential";
    },
    how: "counted calls for n = 14..22; ratio of consecutive counts is constant (about 1.618)",
  },
  "tree-transfer-1": printed,
  "tree-double-1": callCount("f", "f(3)"),
  "tree-order-1": printed,
  "tree-memo-1": printed,
  "tree-nested-1": printed,
  "tree-transfer-height-1": printed,
};

const callCountLoop = [
  "_orig = fib",
  "_n = 0",
  "def fib(k):",
  "    global _n",
  "    _n += 1",
  "    return _orig(k)",
  "_counts = []",
  "for k in range(14, 23):",
  "    _n = 0",
  "    fib(k)",
  "    _counts.append(_n)",
  "for x, y in zip(_counts, _counts[1:]):",
  "    print(round(y / x, 4))",
].join("\n");

/** Numeric fill-in: tries 0..10 in the blank; the key is the only value that prints what the comment asks for. */
function exactBlank(): Probe {
  const candidates = Array.from({ length: 11 }, (_, i) => String(i));
  return {
    programs: (q) => candidates.map((c) => guard(codeOf(q).replace("____", c))),
    derive: (outs, q) => {
      const want = /# should print (\S+)/.exec(codeOf(q))?.[1] ?? "";
      return candidates.filter((_, i) => (outs[i] ?? "").trim() === want).join("|");
    },
    how: "tried 0..10 in the blank; only the key prints the target",
  };
}

/** Questions with no code to run, checked another way, and the ones only a person can judge. */
const STATIC = new Set(["bc-identify-1", "rc-trust-1"]);
const PERSON = new Set(["rc-transfer-2", "cs-explain-1", "bc-explain-1", "tr-explain-1"]);

describe("recursion keys, recomputed (C-001 pre-check)", () => {
  const { questions } = recursionCurriculum;

  test("every question is either probed, checked statically, or left to a person", () => {
    const unhandled = questions.map((q) => q.id).filter((id) => !(id in PROBES) && !STATIC.has(id) && !PERSON.has(id));
    expect(unhandled).toEqual([]);
    expect(questions.filter((q) => PERSON.has(q.id)).every((q) => q.answer_type === "free_text")).toBe(true);
  });

  test("every probed key matches what running the question's code gives", async () => {
    expect(runner).not.toBeNull();
    const probed = questions.flatMap((q) => {
      const probe = PROBES[q.id];
      return probe === undefined ? [] : [{ q, probe, programs: probe.programs(q) }];
    });
    const results = (await runner?.run(probed.flatMap((p) => p.programs))) ?? [];
    let at = 0;
    const derived = probed.map(({ q, probe, programs }) => {
      const outs = results.slice(at, at + programs.length).map((r) => (r.ok ? r.stdout : `!sandbox:${r.error}`));
      at += programs.length;
      return { id: q.id, key: q.expected_answer ?? "", got: probe.derive(outs, q) };
    });
    expect(derived.filter((d) => d.got !== d.key)).toEqual([]);
    expect(derived.length).toBe(55);
  }, SLOW);

  test("bc-identify-1: the base case is the only return line that does not call fact", () => {
    const q = questions.find((x) => x.id === "bc-identify-1");
    if (q === undefined) throw new Error("bc-identify-1 missing");
    const plain = codeOf(q)
      .split("\n")
      .map((l) => l.trim())
      .filter((l) => l.startsWith("return") && !l.includes("fact("));
    expect(plain).toHaveLength(1);
    expect(pick(q, (text) => text === plain[0])).toBe(q.expected_answer ?? "");
  });

  test("rc-trust-1: 5 * fact(4) = 5 * 24 equals the key (SymPy) and math.factorial(5)", async () => {
    const q = questions.find((x) => x.id === "rc-trust-1");
    if (q === undefined) throw new Error("rc-trust-1 missing");
    expect(await checker?.check({ expected: q.expected_answer ?? "", response: "5*24" })).toBe("equivalent");
    const [r] = (await runner?.run(["import math\nprint(math.factorial(5))"])) ?? [];
    expect(r).toEqual({ ok: true, stdout: `${q.expected_answer ?? ""}\n` });
  }, SLOW);
});
