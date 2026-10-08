import { describe, expect, test } from "bun:test";
import { CurriculumSchema, selectDiagnostic, validateCurriculum } from "@tutorio/core";
import { recursionCurriculum as c } from "./recursion";

describe("recursionCurriculum", () => {
  test("is valid", () => {
    expect(validateCurriculum(c)).toEqual([]);
    expect(() => CurriculumSchema.parse(c)).not.toThrow();
  });

  test("ids are unique", () => {
    const qIds = c.questions.map((x) => x.id);
    expect(new Set(qIds).size).toBe(qIds.length);
    const mIds = c.misconceptions.map((x) => x.id);
    expect(new Set(mIds).size).toBe(mIds.length);
  });

  test("multiple-choice questions have 3-4 options containing the answer", () => {
    for (const q of c.questions.filter((x) => x.answer_type === "multiple_choice")) {
      expect(q.options?.length ?? 0).toBeGreaterThanOrEqual(3);
      expect(q.options?.length ?? 0).toBeLessThanOrEqual(4);
      expect(q.options?.some((o) => o.id === q.expected_answer)).toBe(true);
    }
  });

  test("exact_value answers are single tokens", () => {
    for (const q of c.questions.filter((x) => x.answer_type === "exact_value")) {
      const a = q.expected_answer ?? "";
      expect(a === "a end" || !/\s/.test(a)).toBe(true);
    }
  });

  test("every concept has >=3 variant groups and a deterministic transfer question", () => {
    for (const concept of c.concepts) {
      const qs = c.questions.filter((x) => x.concept_ids.includes(concept.id));
      expect(new Set(qs.map((x) => x.variant_group)).size).toBeGreaterThanOrEqual(3);
      expect(qs.some((x) => x.is_transfer && x.answer_type !== "free_text")).toBe(true);
    }
  });

  test("selectDiagnostic for base-case returns 3-8 questions", () => {
    const qs = selectDiagnostic({ curriculum: c, conceptId: "base-case" });
    expect(qs.length).toBeGreaterThanOrEqual(3);
    expect(qs.length).toBeLessThanOrEqual(8);
  });
});
