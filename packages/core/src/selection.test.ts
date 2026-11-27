import { describe, expect, test } from "bun:test";
import { recursionCurriculum as curriculum } from "./fixtures/recursion";
import { selectDiagnostic, selectQuestion } from "./selection";

const base = { curriculum, conceptId: "base-case", seenQuestionIds: [] as string[], seenVariantGroups: [] as string[] };

describe("selectQuestion", () => {
  test("practice returns lowest difficulty unseen, stable by id", () => {
    expect(selectQuestion({ ...base, purpose: "practice" })?.id).toBe("bc-1");
    expect(selectQuestion({ ...base, purpose: "practice", seenQuestionIds: ["bc-1", "bc-2"] })?.id).toBe("bc-3");
  });

  test("with a target difficulty, practice picks the closest unseen question, easier first on ties", () => {
    expect(selectQuestion({ ...base, purpose: "practice", targetDifficulty: 2 })?.id).toBe("bc-3");
    expect(selectQuestion({ ...base, purpose: "practice", targetDifficulty: 5 })?.id).toBe("bc-t");
    expect(selectQuestion({ ...base, purpose: "practice", targetDifficulty: 1 })?.id).toBe("bc-1");
  });

  test("the target never overrides the retry and transfer constraints", () => {
    expect(selectQuestion({ ...base, purpose: "retry", seenVariantGroups: ["bc-c"], targetDifficulty: 2 })?.id).toBe("bc-4");
    expect(selectQuestion({ ...base, purpose: "transfer", targetDifficulty: 1 })?.id).toBe("bc-t");
  });

  test("practice returns null when everything is seen", () => {
    const all = curriculum.questions.map((q) => q.id);
    expect(selectQuestion({ ...base, purpose: "practice", seenQuestionIds: all })).toBeNull();
  });

  test("retry needs an unseen variant group", () => {
    const r = selectQuestion({ ...base, purpose: "retry", seenQuestionIds: ["bc-1"], seenVariantGroups: ["bc-a", "bc-b"] });
    expect(r?.id).toBe("bc-3");
    expect(selectQuestion({ ...base, purpose: "retry", seenVariantGroups: ["bc-a", "bc-b", "bc-c", "bc-d", "bc-t"] })).toBeNull();
  });

  test("transfer needs is_transfer and an unseen group", () => {
    expect(selectQuestion({ ...base, purpose: "transfer" })?.id).toBe("bc-t");
    expect(selectQuestion({ ...base, purpose: "transfer", seenVariantGroups: ["bc-t"] })).toBeNull();
  });

  test("is deterministic", () => {
    expect(selectQuestion({ ...base, purpose: "retry" })).toEqual(selectQuestion({ ...base, purpose: "retry" }));
  });

  test("a retired question id is never served by any purpose or the diagnostic", () => {
    const all = curriculum.questions.filter((q) => q.concept_ids.includes("base-case")).map((q) => q.id);
    for (const purpose of ["diagnostic", "practice", "retry", "transfer"] as const) {
      expect(selectQuestion({ ...base, purpose, excludedTemplateIds: all })).toBeNull();
    }
    expect(selectQuestion({ ...base, purpose: "practice", excludedTemplateIds: ["bc-1"] })?.id).toBe("bc-2");
    expect(selectQuestion({ ...base, purpose: "transfer", excludedTemplateIds: ["bc-t"] })).toBeNull();
    const diag = selectDiagnostic({ curriculum, conceptId: "base-case", excludedTemplateIds: ["bc-1"] });
    expect(diag.length).toBeGreaterThan(0);
    expect(diag.map((q) => q.id)).not.toContain("bc-1");
  });

  test("excluded templates are never served while others still are", () => {
    const tagged = { ...curriculum, questions: curriculum.questions.map((q) => ({ ...q, template_id: "tpl-bad" })) };
    expect(selectQuestion({ ...base, curriculum: tagged, purpose: "practice", excludedTemplateIds: ["tpl-bad"] })).toBeNull();
    const oneBad = { ...curriculum, questions: curriculum.questions.map((q) => (q.id === "bc-1" ? { ...q, template_id: "tpl-bad" } : q)) };
    const served = selectQuestion({ ...base, curriculum: oneBad, purpose: "practice", excludedTemplateIds: ["tpl-bad"] });
    expect(served).not.toBeNull();
    expect(served?.id).not.toBe("bc-1");
  });
});

describe("selectDiagnostic", () => {
  test("covers the target and its direct prerequisites with 3-8 questions", () => {
    const qs = selectDiagnostic({ curriculum, conceptId: "base-case" });
    expect(qs.length).toBeGreaterThanOrEqual(3);
    expect(qs.length).toBeLessThanOrEqual(8);
    expect(qs.map((q) => q.id)).toEqual(["bc-1", "cs-1", "bc-2", "cs-2"]);
    expect(qs.every((q) => q.concept_ids.some((c) => c === "base-case" || c === "call-stack"))).toBe(true);
  });

  test("tops up from the target but never with a transfer item, even below the minimum", () => {
    // functions has two non-transfer items and one transfer item.
    expect(selectDiagnostic({ curriculum, conceptId: "functions" }).map((q) => q.id)).toEqual(["fn-1", "fn-2"]);
  });

  test("never includes transfer items", () => {
    for (const c of curriculum.concepts) {
      expect(selectDiagnostic({ curriculum, conceptId: c.id }).some((q) => q.is_transfer)).toBe(false);
    }
  });

  test("skips seen questions and unknown concepts", () => {
    expect(selectDiagnostic({ curriculum, conceptId: "base-case", seenQuestionIds: ["bc-1"] }).map((q) => q.id)).not.toContain("bc-1");
    expect(selectDiagnostic({ curriculum, conceptId: "ghost" })).toEqual([]);
  });

  test("excluded templates never appear in diagnostics", () => {
    const tagged = { ...curriculum, questions: curriculum.questions.map((q) => ({ ...q, template_id: "tpl-bad" })) };
    expect(selectDiagnostic({ curriculum: tagged, conceptId: "base-case", excludedTemplateIds: ["tpl-bad"] })).toEqual([]);
    const served = selectDiagnostic({ curriculum, conceptId: "base-case", excludedTemplateIds: ["tpl-bad"] });
    expect(served.length).toBeGreaterThan(0);
  });

  test("language choice serves its language plus neutral and legacy untagged questions", () => {
    const ids = ["py", "c", "neutral", "legacy"];
    const tags = ["python", "c", "neutral"] as const;
    const questions = curriculum.questions.filter((q) => q.concept_ids.includes("base-case")).slice(0, 4).map((q, i) => {
      const tag = tags.at(i);
      return { ...q, id: ids.at(i) ?? "legacy", variant_group: `language-${String(i)}`, difficulty: i + 1, ...(tag === undefined ? {} : { language_tag: tag }) };
    });
    const taggedCurriculum = { ...curriculum, questions };
    const select = (language: "python" | "c") => selectQuestion({ curriculum: taggedCurriculum, conceptId: "base-case", purpose: "practice", seenQuestionIds: [], seenVariantGroups: [], language })?.id;
    expect(select("python")).toBe("py");
    expect(selectQuestion({ curriculum: taggedCurriculum, conceptId: "base-case", purpose: "practice", seenQuestionIds: ["py"], seenVariantGroups: [], language: "python" })?.id).toBe("neutral");
    expect(selectQuestion({ curriculum: taggedCurriculum, conceptId: "base-case", purpose: "practice", seenQuestionIds: ["py", "neutral"], seenVariantGroups: [], language: "python" })?.id).toBe("legacy");
    expect(select("c")).toBe("c");
  });
});
