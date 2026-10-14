import { describe, expect, test } from "bun:test";
import { visualProblems, VisualSpecSchema, type Question } from "@tutorio/core";
import { createPyodideRunner } from "../sandbox";
import {
  callStackVisual,
  extractPython,
  parseTrace,
  recursionTreeVisual,
  traceVisual,
  tracedProgram,
  type TraceEvent,
} from "./trace";

const call = (fn: string, args: string, depth: number): TraceEvent => ({ event: "call", fn, args, value: null, depth });
const ret = (fn: string, value: string, depth: number): TraceEvent => ({ event: "return", fn, args: "", value, depth });
// fact(2) -> fact(1) -> fact(0)
const factEvents: TraceEvent[] = [
  call("fact", "2", 0),
  call("fact", "1", 1),
  call("fact", "0", 2),
  ret("fact", "1", 2),
  ret("fact", "1", 1),
  ret("fact", "2", 0),
];
const meta = { title: "fact(2)", sourceQuestionId: "q1" };
const ctx = { allowedNumbers: new Set<string>(), knownQuestionIds: new Set(["q1"]) };

describe("extractPython", () => {
  test("returns the first python fence or null", () => {
    expect(extractPython("What?\n\n```python\nprint(1)\n```\n")).toBe("print(1)");
    expect(extractPython("no code here")).toBeNull();
  });
});

describe("parseTrace", () => {
  const line = (o: object): string => `hello\n__TUTORIO_TRACE__${JSON.stringify(o)}\n`;

  test("reads the marked line among the program's own output", () => {
    const out = parseTrace(line({ events: factEvents, raised: false, truncated: false }));
    expect(out?.events).toHaveLength(6);
    expect(out?.raised).toBe(false);
  });

  test("returns null for a missing, malformed or truncated trace", () => {
    expect(parseTrace("just output")).toBeNull();
    expect(parseTrace("__TUTORIO_TRACE__{nope")).toBeNull();
    expect(parseTrace(line({ events: [], raised: false, truncated: true }))).toBeNull();
  });
});

describe("visuals from a trace", () => {
  test("call stack grows then unwinds and passes the schema and integrity checks", () => {
    const v = callStackVisual(factEvents, meta);
    expect(v?.kind).toBe("call-stack");
    if (v?.kind !== "call-stack") throw new Error("expected a call stack");
    expect(v.snapshots).toHaveLength(6);
    expect(v.snapshots[2]?.stack.map((f) => f.call)).toEqual(["fact(2)", "fact(1)", "fact(0)"]);
    expect(v.snapshots[3]?.stack[2]?.returned).toBe("1");
    expect(VisualSpecSchema.safeParse(v).success).toBe(true);
    expect(visualProblems(v, ctx)).toEqual([]);
  });

  test("recursion tree has one root and records return values", () => {
    const v = recursionTreeVisual(factEvents, meta);
    if (v?.kind !== "recursion-tree") throw new Error("expected a tree");
    expect(v.nodes.map((n) => [n.parentId, n.call, n.returned])).toEqual([
      [null, "fact(2)", "2"],
      ["n0", "fact(1)", "1"],
      ["n1", "fact(0)", "1"],
    ]);
    expect(visualProblems(v, ctx)).toEqual([]);
  });

  test("two top-level calls, unbalanced events and oversized traces give null", () => {
    expect(recursionTreeVisual([call("f", "1", 0), ret("f", "1", 0), call("f", "2", 0), ret("f", "2", 0)], meta)).toBeNull();
    expect(callStackVisual([ret("f", "1", 0)], meta)).toBeNull();
    expect(callStackVisual([call("f", "1", 0)], meta)).toBeNull();
    const deep = Array.from({ length: 13 }, (_, i) => call("f", String(i), i));
    expect(callStackVisual(deep, meta)).toBeNull();
  });
});

describe("traceVisual in the real sandbox", () => {
  const runner = createPyodideRunner();
  const q = (prompt: string): Question => ({
    id: "q1",
    concept_ids: ["c"],
    variant_group: "g",
    difficulty: 1,
    answer_type: "exact_value",
    prompt,
    expected_answer: "0",
    is_transfer: false,
    source: "authored",
  });
  const SLOW = 60_000;

  test("traces countdown, and refuses programs that raise or have no code", async () => {
    if (runner === null) return;
    const good = q("Peak?\n\n```python\ndef countdown(n):\n    if n == 0:\n        return\n    countdown(n - 1)\n\ncountdown(3)\n```");
    const tree = await traceVisual(runner, good, "recursion-tree", "countdown(3)");
    expect(tree?.kind === "recursion-tree" && tree.nodes.map((n) => n.call)).toEqual(["countdown(3)", "countdown(2)", "countdown(1)", "countdown(0)"]);
    const stack = await traceVisual(runner, good, "call-stack", "countdown(3)");
    expect(stack?.kind).toBe("call-stack");

    const raising = q("Runs?\n\n```python\ndef count(n):\n    count(n - 1)\n\ncount(3)\n```");
    expect(await traceVisual(runner, raising, "call-stack", "count")).toBeNull();
    expect(await traceVisual(runner, q("No code at all"), "call-stack", "x")).toBeNull();
  }, SLOW);

  test("the prelude embeds user code as data", () => {
    expect(tracedProgram('print("hi")\n')).toContain('__src = "print(\\"hi\\")\\n"');
  });
});
