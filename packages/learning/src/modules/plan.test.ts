import { describe, expect, test } from "bun:test";
import type { ModulePlannerOutput } from "./agents";
import { validateModulePlan } from "./plan";

type Concept = ModulePlannerOutput["result"]["concepts"][number];

const concept = (key: string, extra: Partial<Concept> = {}): Concept => ({
  key,
  name: `Name ${key}`,
  description: `About ${key}.`,
  outline_topic: 0,
  prerequisite_keys: [],
  difficulty: 2,
  misconceptions: [],
  ...extra,
});
const many = (n: number): Concept[] => Array.from({ length: n }, (_, i) => concept(`c${String(i + 1)}`));
const plan = (concepts: Concept[], topics = 9, refusal = "") => validateModulePlan({ refusal, concepts }, topics);

function okPlan(concepts: Concept[], topics = 9) {
  const p = plan(concepts, topics);
  if (!p.ok) throw new Error(p.code);
  return p;
}

describe("validateModulePlan", () => {
  test("accepts 6 and 30 concepts, rejects 5 and 31", () => {
    expect(plan(many(6)).ok).toBe(true);
    expect(plan(many(30)).ok).toBe(true);
    expect(plan(many(5))).toEqual({ ok: false, code: "too_few_concepts" });
    expect(plan(many(31))).toEqual({ ok: false, code: "too_many_concepts" });
  });

  test("a refusal fails the plan", () => {
    expect(plan(many(8), 9, "not a course")).toEqual({ ok: false, code: "refused" });
  });

  test("keys are made safe and unique, and empty or duplicate concepts are dropped", () => {
    const p = okPlan([
      concept("Set Theory!"),
      concept("set-theory"),
      concept("  ", { name: " " }),
      concept("x", { name: "  " }),
      concept("a/b/../c"),
      concept("d"),
      concept("e"),
      concept("f"),
      concept("g"),
    ]);
    expect(p.concepts.map((c) => c.key)).toEqual(["set-theory", "a-b-c", "d", "e", "f", "g"]);
    expect(okPlan([...many(6), concept("k".repeat(80))]).concepts.every((c) => c.key.length <= 40)).toBe(true);
  });

  test("unknown and self prerequisites are dropped; known ones are renamed along with their concept", () => {
    const p = okPlan([
      concept("A B", { prerequisite_keys: ["A B", "nope", "C D"] }),
      concept("C D"),
      ...many(4),
    ]);
    expect(p.concepts.find((c) => c.key === "a-b")?.prerequisite_keys).toEqual(["c-d"]);
  });

  test("the edge that closes a cycle is dropped, the rest stay", () => {
    const p = okPlan([
      concept("a", { prerequisite_keys: ["c"] }),
      concept("b", { prerequisite_keys: ["a"] }),
      concept("c", { prerequisite_keys: ["b", "d"] }),
      concept("d"),
      concept("e"),
      concept("f"),
    ]);
    const by = Object.fromEntries(p.concepts.map((c) => [c.key, c.prerequisite_keys]));
    expect(by["a"]).toEqual(["c"]);
    expect(by["b"]).toEqual(["a"]);
    // c -> b would close c -> b -> a -> c, so it goes; c -> d stays.
    expect(by["c"]).toEqual(["d"]);
  });

  test("concepts follow outline order, with planner additions beside the topic before them; invalid topics become null", () => {
    const p = okPlan([
      concept("late", { outline_topic: 3 }),
      concept("early", { outline_topic: 1 }),
      concept("extra", { outline_topic: 0 }),
      concept("bad", { outline_topic: 99 }),
      concept("mid", { outline_topic: 2 }),
      concept("neg", { outline_topic: -4 }),
    ]);
    expect(p.concepts.map((c) => c.key)).toEqual(["early", "extra", "bad", "mid", "neg", "late"]);
    expect(p.outlineTopics.get("late")).toBe(3);
    expect(p.outlineTopics.get("bad")).toBeNull();
    expect(p.outlineTopics.get("neg")).toBeNull();
  });

  test("difficulty is clamped to 1..5 and misconceptions are cleaned", () => {
    const p = okPlan([
      concept("a", { difficulty: 9, misconceptions: [{ key: "M 1", description: "x" }, { key: "m-1", description: "dup" }, { key: "m2", description: " " }] }),
      concept("b", { difficulty: -3 }),
      ...many(4).map((c) => ({ ...c, key: `z${c.key}` })),
    ]);
    expect(p.concepts[0]?.difficulty).toBe(5);
    expect(p.concepts[0]?.misconceptions).toEqual([{ key: "m-1", description: "x" }]);
    expect(p.concepts[1]?.difficulty).toBe(1);
  });
});
