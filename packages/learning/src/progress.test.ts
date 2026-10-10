import { describe, expect, test } from "bun:test";
import type { Curriculum, Question } from "@tutorio/core";
import { pickQuestion } from "./progress";

const q = (id: string, group: string, difficulty: number, transfer = false): Question => ({
  id,
  concept_ids: ["c"],
  variant_group: group,
  difficulty,
  answer_type: "exact_value",
  prompt: "p",
  expected_answer: "1",
  is_transfer: transfer,
  source: "authored",
});

// The transfer item has the lowest difficulty, so plain selection would reach it first.
const curriculum: Curriculum = {
  id: "cur",
  slug: "cur",
  title: "t",
  version: "1",
  status: "draft",
  concepts: [{ id: "c", curriculum_id: "cur", name: "c", description: "", prerequisite_concept_ids: [], difficulty: 1 }],
  questions: [q("t-1", "t", 1, true), q("a-1", "a", 2), q("a-2", "a", 2), q("b-1", "b", 3)],
  misconceptions: [],
};

const none = { ids: [], groups: [] };

describe("pickQuestion", () => {
  test("practice skips transfer items", () => {
    expect(pickQuestion(curriculum, "c", "practice", none)?.id).toBe("a-1");
  });

  test("practice is exhausted once only transfer items are left", () => {
    expect(pickQuestion(curriculum, "c", "practice", { ids: ["a-1", "a-2", "b-1"], groups: ["a", "b"] })).toBeNull();
  });

  test("retry prefers an unseen group, then any unseen non-transfer item", () => {
    expect(pickQuestion(curriculum, "c", "retry", { ids: ["a-1"], groups: ["a"] })?.id).toBe("b-1");
    expect(pickQuestion(curriculum, "c", "retry", { ids: ["a-1", "b-1"], groups: ["a", "b"] })?.id).toBe("a-2");
  });

  test("retry never falls back to a transfer item", () => {
    expect(pickQuestion(curriculum, "c", "retry", { ids: ["a-1", "a-2", "b-1"], groups: ["a", "b"] })).toBeNull();
  });

  test("transfer still gets the transfer item", () => {
    expect(pickQuestion(curriculum, "c", "transfer", { ids: ["a-1", "b-1"], groups: ["a", "b"] })?.id).toBe("t-1");
  });

  test("questions from excluded templates are never served while others still are", () => {
    const retired = new Set(["tpl-bad"]);
    const tagged = { ...curriculum, questions: curriculum.questions.map((x) => ({ ...x, template_id: "tpl-bad" })) };
    expect(pickQuestion(tagged, "c", "practice", none, retired)).toBeNull();
    const oneBad = { ...curriculum, questions: curriculum.questions.map((x) => (x.id === "a-1" ? { ...x, template_id: "tpl-bad" } : x)) };
    const served = pickQuestion(oneBad, "c", "practice", none, retired);
    expect(served).not.toBeNull();
    expect(served?.id).not.toBe("a-1");
  });
});
