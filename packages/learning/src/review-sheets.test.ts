import { describe, expect, test } from "bun:test";
import { recursionCurriculum } from "@tutorio/content";
import { parseCsv, REVIEW_COLUMNS, scoreReview } from "./benchmark";
import { recursionKeySheet, recursionRubricSheet, sampleReviewSheet } from "./review-sheets";

describe("recursion key sheet (C-001)", () => {
  const rows = parseCsv(recursionKeySheet());
  test("has the review columns and one row per question, with every verdict left blank", () => {
    expect(rows[0]).toEqual([...REVIEW_COLUMNS]);
    expect(rows).toHaveLength(recursionCurriculum.questions.length + 1);
    const col = (n: string): number => REVIEW_COLUMNS.indexOf(n as (typeof REVIEW_COLUMNS)[number]);
    for (const r of rows.slice(1)) {
      expect([r[col("key_correct")], r[col("question_clear")], r[col("notes")]]).toEqual(["", "", ""]);
      expect((r[col("key")] ?? "").length).toBeGreaterThan(0);
    }
  });
  test("is scored as unreviewed by bench:score until a person fills it in", () => {
    const score = scoreReview(recursionKeySheet());
    expect(score.reviewed).toBe(0);
    expect(score.passes).toBe(false);
  });
  test("the rubric sheet lists each free-text rubric", () => {
    const md = recursionRubricSheet();
    const free = recursionCurriculum.questions.filter((q) => q.answer_type === "free_text");
    expect(free.length).toBeGreaterThan(0);
    for (const q of free) expect(md).toContain(`## ${q.id}`);
  });
});

describe("generation sample sheet (G-009)", () => {
  const header = REVIEW_COLUMNS.join(",");
  const line = (id: string, verdict: string) => `"c","k","${id}","exact_value","solver","p ${id}","","1","","${verdict}","Y","model note ${id}"`;
  const csv = [header, ...Array.from({ length: 50 }, (_, i) => line(`q${String(i)}`, i === 3 || i === 40 ? "N" : "Y"))].join("\n") + "\n";

  test("keeps every flagged row plus a seeded sample of the rest, with verdicts blanked", () => {
    const out = sampleReviewSheet(csv, { sample: 10, seed: 7 });
    expect(out.flagged).toBe(2);
    expect(out.sampled).toBe(10);
    const rows = parseCsv(out.csv).slice(1);
    expect(rows).toHaveLength(12);
    const id = (r: string[]): string => r[2] ?? "";
    expect(rows.slice(0, 2).map(id)).toEqual(["q3", "q40"]);
    for (const r of rows) {
      expect(r[9]).toBe("");
      expect(r[10]).toBe("");
    }
    expect(rows[0]?.[11]).toContain("flagged by the model review");
    expect(rows[0]?.[11]).toContain("model note q3");
    expect(rows[5]?.[11]).toContain("random sample");
  });

  test("is repeatable for a seed and differs for another", () => {
    const a = sampleReviewSheet(csv, { sample: 10, seed: 7 }).csv;
    expect(sampleReviewSheet(csv, { sample: 10, seed: 7 }).csv).toBe(a);
    expect(sampleReviewSheet(csv, { sample: 10, seed: 8 }).csv).not.toBe(a);
  });

  test("a file without the verdict columns is refused", () => {
    expect(() => sampleReviewSheet("a,b\n1,2\n", { sample: 1, seed: 1 })).toThrow("verdict columns");
  });
});
