import { describe, expect, test } from "bun:test";
import { GoldenItemSchema, scoreGolden, type GoldenItem } from "./golden";

const item = (n: number, extra: Partial<GoldenItem> = {}): GoldenItem => ({
  id: `g-${String(n)}`,
  subject: "maths",
  syllabus_code: "MATH-1",
  tier: "computed",
  prompt: `Question ${String(n)}`,
  options: [],
  key: "1",
  label: "correct",
  labelled_by: "teacher-a",
  ...extra,
});

const many = (count: number, extra: (n: number) => Partial<GoldenItem> = () => ({})): GoldenItem[] =>
  Array.from({ length: count }, (_, i) => item(i, extra(i)));

describe("scoreGolden", () => {
  test("passes only with enough labelled questions and at least 90% correct keys", () => {
    const report = scoreGolden(many(200, (n) => (n < 10 ? { label: "incorrect" } : {})));
    expect(report.overall).toEqual({ shipped: 200, correct: 190, precision: 0.95 });
    expect(report.verdict).toBe("pass");
    expect(report.wrongKeys).toHaveLength(10);
  });

  test("fails below the target and names the wrong keys", () => {
    const report = scoreGolden(many(200, (n) => (n < 30 ? { label: "ambiguous" } : {})));
    expect(report.verdict).toBe("fail");
    expect(report.problems.join(" ")).toContain("overall precision 85.0%");
    expect(report.wrongKeys).toHaveLength(30);
  });

  test("a good score on too small a sample is not a pass", () => {
    const report = scoreGolden(many(50));
    expect(report.overall.precision).toBe(1);
    expect(report.verdict).toBe("insufficient_data");
  });

  test("unverified questions are never shipped, so they do not count", () => {
    const report = scoreGolden([...many(200), ...many(100, () => ({ tier: "unverified", label: "incorrect" }))]);
    expect(report.overall.shipped).toBe(200);
    expect(report.verdict).toBe("pass");
  });

  test("a weak subject fails the gate even when the overall score is high", () => {
    const items = [...many(300), ...many(40, (n) => ({ id: `b-${String(n)}`, subject: "biology" as const, tier: "grounded" as const, label: n < 10 ? ("incorrect" as const) : ("correct" as const) }))];
    const report = scoreGolden(items);
    expect(report.overall.precision).toBeGreaterThan(0.9);
    expect(report.bySubject.biology.precision).toBe(0.75);
    expect(report.verdict).toBe("fail");
    expect(report.problems.join(" ")).toContain("biology precision 75.0%");
  });

  test("reports each tier separately", () => {
    const report = scoreGolden([...many(5), ...many(3, (n) => ({ id: `m-${String(n)}`, tier: "model_agreed" as const, label: n === 0 ? ("incorrect" as const) : ("correct" as const) }))]);
    expect(report.byTier.computed.precision).toBe(1);
    expect(report.byTier.model_agreed).toEqual({ shipped: 3, correct: 2, precision: 2 / 3 });
    expect(report.byTier.grounded.precision).toBeNull();
  });
});

describe("GoldenItemSchema", () => {
  test("requires who labelled the question and a label from the fixed set", () => {
    expect(GoldenItemSchema.safeParse({ ...item(1), labelled_by: "" }).success).toBe(false);
    expect(GoldenItemSchema.safeParse({ ...item(1), label: "maybe" }).success).toBe(false);
    expect(GoldenItemSchema.safeParse(item(1)).success).toBe(true);
  });
});
