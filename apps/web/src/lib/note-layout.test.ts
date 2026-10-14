import { describe, expect, test } from "bun:test";
import { CallStackVisualSchema, FlowVisualSchema, RecursionTreeVisualSchema, TimelineVisualSchema } from "@tutorio/core";
import { layoutCallStack, layoutFlow, layoutTimeline, layoutTree, wrapLines, type Layout } from "./note-layout";

function overlaps(l: Layout): boolean {
  return l.boxes.some((a, i) =>
    l.boxes.some((b, j) => j > i && a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h),
  );
}
function inside(l: Layout): boolean {
  return l.boxes.every((b) => b.x >= 0 && b.y >= 0 && b.x + b.w <= l.width && b.y + b.h <= l.height);
}

describe("wrapLines", () => {
  test("wraps at word boundaries and splits over-long words", () => {
    expect(wrapLines("one two three", 7)).toEqual(["one two", "three"]);
    expect(wrapLines("abcdefghij", 4)).toEqual(["abcd", "efgh", "ij"]);
    expect(wrapLines("   ")).toEqual([""]);
  });
});

describe("layoutFlow", () => {
  const spec = FlowVisualSchema.parse({
    kind: "flow",
    title: "Flow",
    nodes: [
      { id: "a", label: "Start" },
      { id: "b", label: "Check the base case" },
      { id: "c", label: "Recurse" },
      { id: "d", label: "Return" },
    ],
    edges: [
      { from: "a", to: "b" },
      { from: "b", to: "c" },
      { from: "b", to: "d" },
    ],
  });

  test("layers left to right, stacks siblings, and never overlaps", () => {
    const l = layoutFlow(spec);
    const xs = l.boxes.map((b) => b.x);
    expect(xs[0]).toBeLessThan(xs[1] ?? 0);
    expect(xs[1]).toBeLessThan(xs[2] ?? 0);
    expect(l.boxes[2]?.x).toBe(l.boxes[3]?.x);
    expect(l.boxes[2]?.y).not.toBe(l.boxes[3]?.y);
    expect(l.arrows).toHaveLength(3);
    expect(overlaps(l)).toBe(false);
    expect(inside(l)).toBe(true);
  });

  test("is deterministic and survives a cycle", () => {
    expect(layoutFlow(spec)).toEqual(layoutFlow(spec));
    const cyc = FlowVisualSchema.parse({
      kind: "flow",
      title: "Loop",
      nodes: [
        { id: "a", label: "A" },
        { id: "b", label: "B" },
      ],
      edges: [
        { from: "a", to: "b" },
        { from: "b", to: "a" },
      ],
    });
    expect(overlaps(layoutFlow(cyc))).toBe(false);
  });
});

describe("layoutTimeline", () => {
  test("stacks steps downward with an arrow between each pair", () => {
    const spec = TimelineVisualSchema.parse({
      kind: "timeline",
      title: "T",
      steps: [
        { label: "First", detail: "x ".repeat(40).trim() },
        { label: "Second", detail: "" },
        { label: "Third", detail: "done" },
      ],
    });
    const l = layoutTimeline(spec);
    expect(l.boxes.map((b) => b.y)).toEqual([...l.boxes.map((b) => b.y)].sort((a, b) => a - b));
    expect(l.arrows).toHaveLength(2);
    expect(overlaps(l)).toBe(false);
    expect(inside(l)).toBe(true);
  });
});

describe("layoutCallStack", () => {
  test("grows upward from a shared floor, one column per snapshot", () => {
    const spec = CallStackVisualSchema.parse({
      kind: "call-stack",
      title: "S",
      sourceQuestionId: "q",
      snapshots: [
        { stack: [{ call: "f(2)", returned: null }] },
        {
          stack: [
            { call: "f(2)", returned: null },
            { call: "f(1)", returned: null },
          ],
        },
        { stack: [{ call: "f(2)", returned: "2" }] },
      ],
    });
    const l = layoutCallStack(spec);
    expect(l.boxes).toHaveLength(4);
    const [a, b, c, d] = l.boxes;
    expect(a?.y).toBe(b?.y);
    expect(c?.y).toBeLessThan(b?.y ?? 0);
    expect(d?.x).toBeGreaterThan(c?.x ?? 0);
    expect(overlaps(l)).toBe(false);
    expect(inside(l)).toBe(true);
  });
});

describe("layoutTree", () => {
  const spec = RecursionTreeVisualSchema.parse({
    kind: "recursion-tree",
    title: "T",
    sourceQuestionId: "q",
    nodes: [
      { id: "n0", parentId: null, call: "fib(3)", returned: "2" },
      { id: "n1", parentId: "n0", call: "fib(2)", returned: "1" },
      { id: "n2", parentId: "n0", call: "fib(1)", returned: "1" },
      { id: "n3", parentId: "n1", call: "fib(1)", returned: "1" },
      { id: "n4", parentId: "n1", call: "fib(0)", returned: "0" },
    ],
  });

  test("centres a parent over its children and puts depth on the y axis", () => {
    const l = layoutTree(spec);
    const [root, left, right, ll, lr] = l.boxes;
    if (root === undefined || left === undefined || right === undefined || ll === undefined || lr === undefined) throw new Error("boxes");
    expect(root.x + root.w / 2).toBeCloseTo((left.x + left.w / 2 + right.x + right.w / 2) / 2);
    expect(left.x + left.w / 2).toBeCloseTo((ll.x + ll.w / 2 + lr.x + lr.w / 2) / 2);
    expect(root.y).toBeLessThan(left.y);
    expect(left.y).toBeLessThan(ll.y);
    expect(l.arrows).toHaveLength(4);
    expect(overlaps(l)).toBe(false);
    expect(inside(l)).toBe(true);
  });
});
