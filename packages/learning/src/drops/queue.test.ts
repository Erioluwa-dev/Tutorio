import { describe, expect, test } from "bun:test";
import type { MasteryState } from "@tutorio/core";
import { buildDropQueue, type DropQueueFacts } from "./queue";

const c = (id: string) => ({ conceptId: id, name: id.toUpperCase() });
const facts = (over: Partial<DropQueueFacts> = {}): DropQueueFacts => ({
  assumed: [],
  covered: [],
  extras: [],
  prerequisites: [],
  mastery: new Map<string, MasteryState>(),
  ...over,
});
const ids = (q: ReturnType<typeof buildDropQueue>): string[] => q.items.map((i) => i.conceptId);

describe("buildDropQueue", () => {
  test("orders weak assumed first, then covered, then extras", () => {
    const q = buildDropQueue(facts({ assumed: [c("a1")], covered: [c("c1"), c("c2")], extras: [c("x1"), c("x2")] }));
    expect(ids(q)).toEqual(["a1", "c1", "c2", "x1", "x2"]);
    expect(q.items.map((i) => [i.kind, i.reason])).toEqual([
      ["shared", "revise_first"], ["shared", "covered"], ["shared", "covered"], ["overlay", "extra"], ["overlay", "extra"],
    ]);
  });

  test("drops an assumed concept that is no longer below developing", () => {
    const q = buildDropQueue(facts({ assumed: [c("a1"), c("a2")], mastery: new Map<string, MasteryState>([["a1", "DEVELOPING"]]) }));
    expect(ids(q)).toEqual(["a2"]);
  });

  test("orders covered concepts by prerequisite, ties by input order", () => {
    const q = buildDropQueue(facts({ covered: [c("c3"), c("c1"), c("c2")], prerequisites: [{ conceptId: "c3", prerequisiteId: "c2" }, { conceptId: "c2", prerequisiteId: "c1" }] }));
    expect(ids(q)).toEqual(["c1", "c2", "c3"]);
    const tie = buildDropQueue(facts({ covered: [c("b"), c("a")] }));
    expect(ids(tie)).toEqual(["b", "a"]);
  });

  test("ignores prerequisites outside the group and survives cycles", () => {
    const outside = buildDropQueue(facts({ covered: [c("c1")], prerequisites: [{ conceptId: "c1", prerequisiteId: "zz" }] }));
    expect(ids(outside)).toEqual(["c1"]);
    const cyc = buildDropQueue(facts({
      covered: [c("c1"), c("c2"), c("c3")],
      prerequisites: [{ conceptId: "c1", prerequisiteId: "c2" }, { conceptId: "c2", prerequisiteId: "c1" }, { conceptId: "c3", prerequisiteId: "c3" }],
    }));
    expect(ids(cyc).sort()).toEqual(["c1", "c2", "c3"]);
    expect(cyc.items).toHaveLength(3);
  });

  test("marks done at PROFICIENT or MASTERED and picks the first not-done as next", () => {
    const q = buildDropQueue(facts({
      covered: [c("c1"), c("c2"), c("c3")],
      mastery: new Map<string, MasteryState>([["c1", "MASTERED"], ["c2", "DEVELOPING"], ["c3", "PROFICIENT"]]),
    }));
    expect(q.items.map((i) => i.done)).toEqual([true, false, true]);
    expect(q.items[1]?.state).toBe("DEVELOPING");
    expect(q.next?.conceptId).toBe("c2");
    expect(q.finished).toBe(false);
  });

  test("an empty queue has no next and is not finished; all done is finished", () => {
    const empty = buildDropQueue(facts());
    expect(empty).toEqual({ items: [], next: null, finished: false });
    const all = buildDropQueue(facts({ covered: [c("c1")], mastery: new Map<string, MasteryState>([["c1", "PROFICIENT"]]) }));
    expect(all.next).toBeNull();
    expect(all.finished).toBe(true);
  });

  test("a concept listed twice appears once, at its earliest group", () => {
    const q = buildDropQueue(facts({ assumed: [c("a")], covered: [c("a"), c("b")] }));
    expect(ids(q)).toEqual(["a", "b"]);
  });
});
