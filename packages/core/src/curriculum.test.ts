import { describe, expect, test } from "bun:test";
import { CurriculumSchema, validateCurriculum, type Curriculum, type CurriculumErrorCode, type Question } from "./curriculum";
import { recursionCurriculum } from "./fixtures/recursion";

const codes = (c: Curriculum): CurriculumErrorCode[] => validateCurriculum(c).map((e) => e.code);
const withQuestions = (fn: (qs: Question[]) => Question[]): Curriculum => ({
  ...recursionCurriculum,
  questions: fn(recursionCurriculum.questions),
});

describe("validateCurriculum", () => {
  test("fixture is valid and parses with the schema", () => {
    expect(validateCurriculum(recursionCurriculum)).toEqual([]);
    expect(CurriculumSchema.safeParse(recursionCurriculum).success).toBe(true);
  });

  test("unknown prerequisite", () => {
    const c: Curriculum = {
      ...recursionCurriculum,
      concepts: recursionCurriculum.concepts.map((x) => (x.id === "functions" ? { ...x, prerequisite_concept_ids: ["nope"] } : x)),
    };
    expect(codes(c)).toContain("unknown_prerequisite");
  });

  test("prerequisite cycle", () => {
    const c: Curriculum = {
      ...recursionCurriculum,
      concepts: recursionCurriculum.concepts.map((x) => (x.id === "functions" ? { ...x, prerequisite_concept_ids: ["base-case"] } : x)),
    };
    expect(codes(c)).toContain("prerequisite_cycle");
  });

  test("fewer than two variant groups", () => {
    const c = withQuestions((qs) => qs.filter((q) => q.id !== "fn-2" && q.id !== "fn-t").concat([]));
    expect(codes(c)).toContain("too_few_variant_groups");
  });

  test("no transfer question", () => {
    const c = withQuestions((qs) => qs.map((q) => (q.id === "fn-t" ? { ...q, is_transfer: false } : q)));
    expect(codes(c)).toEqual(["no_transfer_question"]);
  });

  test("multiple choice answer not in options", () => {
    const c = withQuestions((qs) => qs.map((q) => (q.id === "cs-2" ? { ...q, expected_answer: "zzz" } : q)));
    expect(codes(c)).toEqual(["mc_answer_not_in_options"]);
  });

  test("missing expected_answer for MC and exact_value", () => {
    const strip = ({ expected_answer: _unused, ...rest }: Question): Question => rest;
    const c = withQuestions((qs) => qs.map((q) => (q.id === "cs-2" || q.id === "fn-1" ? strip(q) : q)));
    expect(codes(c)).toEqual(["missing_expected_answer", "missing_expected_answer"]);
  });

  test("free_text without rubric", () => {
    const strip = ({ rubric: _unused, ...rest }: Question): Question => rest;
    const c = withQuestions((qs) => qs.map((q) => (q.id === "rc-t" ? strip(q) : q)));
    expect(codes(c)).toEqual(["missing_rubric"]);
  });

  test("rubric with duplicate ids, an impossible partial_min, or a mistake linked outside the concept's catalog", () => {
    const c = withQuestions((qs) =>
      qs.map((q) => {
        if (q.id !== "rc-t" || q.rubric === undefined) return q;
        const dupe = q.rubric.must_include[0] ?? { id: "x", description: "x" };
        return {
          ...q,
          rubric: {
            ...q.rubric,
            must_include: [...q.rubric.must_include, dupe],
            common_mistakes: [{ id: "m", description: "d", misconception_id: "mis-no-base" }],
            partial_min: 9,
          },
        };
      }),
    );
    expect(codes(c)).toEqual(["invalid_rubric", "invalid_rubric", "invalid_rubric"]);
  });

  test("misconception with unknown concept", () => {
    const c: Curriculum = {
      ...recursionCurriculum,
      misconceptions: [{ id: "m", concept_id: "ghost", description: "", indicators: [] }],
    };
    expect(codes(c)).toEqual(["unknown_concept_in_misconception"]);
  });

  test("question with unknown concept", () => {
    const c = withQuestions((qs) => qs.map((q) => (q.id === "fn-1" ? { ...q, concept_ids: ["functions", "ghost"] } : q)));
    expect(codes(c)).toEqual(["unknown_concept_in_question"]);
  });
});
