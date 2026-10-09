import { describe, expect, test } from "bun:test";
import { gradeFromRubric, rubricProblems, type CriterionVerdict, type Rubric } from "./rubric";

const rubric: Rubric = {
  profile: "explain_concept",
  must_include: [
    { id: "a", description: "first idea" },
    { id: "b", description: "second idea" },
    { id: "c", description: "third idea" },
  ],
  common_mistakes: [{ id: "m", description: "a wrong idea" }],
  no_credit: ["It just works."],
  partial_min: 2,
};

const judge = (a: CriterionVerdict, b: CriterionVerdict, c: CriterionVerdict, mistakes: string[] = []) => ({ criteria: { a, b, c }, mistakes });

describe("gradeFromRubric", () => {
  test("every criterion met and no mistake is correct in both modes", () => {
    for (const mode of ["learning", "exam"] as const) {
      expect(gradeFromRubric(rubric, judge("met", "met", "met"), mode).outcome).toBe("correct");
    }
  });

  test("partial credit needs partial_min points", () => {
    expect(gradeFromRubric(rubric, judge("met", "met", "not_met"), "learning").outcome).toBe("partially_correct");
    expect(gradeFromRubric(rubric, judge("met", "not_met", "not_met"), "learning").outcome).toBe("incorrect");
  });

  test("learning counts a partly met criterion as half; exam counts it as nothing", () => {
    const j = judge("met", "partly_met", "partly_met");
    expect(gradeFromRubric(rubric, j, "learning").outcome).toBe("partially_correct");
    expect(gradeFromRubric(rubric, j, "exam").outcome).toBe("incorrect");
    // Partly met is never full credit, even in learning mode.
    expect(gradeFromRubric(rubric, judge("met", "met", "partly_met"), "learning").outcome).toBe("partially_correct");
  });

  test("a stated mistake caps learning at partial credit and forfeits credit in exam mode", () => {
    const j = judge("met", "met", "met", ["m"]);
    expect(gradeFromRubric(rubric, j, "learning").outcome).toBe("partially_correct");
    expect(gradeFromRubric(rubric, j, "exam").outcome).toBe("incorrect");
  });

  test("a judgement that skips a criterion is insufficient evidence", () => {
    const g = gradeFromRubric(rubric, { criteria: { a: "met", b: "met" }, mistakes: [] }, "learning");
    expect(g.outcome).toBe("insufficient_evidence");
  });

  test("unknown mistake ids are ignored and the result lists what was met and missed", () => {
    const g = gradeFromRubric(rubric, judge("met", "partly_met", "met", ["made-up"]), "learning");
    expect(g).toEqual({ outcome: "partially_correct", met: ["a", "c"], missed: ["b"], mistakes: [] });
  });
});

describe("rubricProblems", () => {
  test("accepts a well-formed rubric", () => {
    expect(rubricProblems(rubric)).toEqual([]);
  });

  test("rejects duplicate ids across criteria and mistakes, and an unreachable partial_min", () => {
    expect(rubricProblems({ ...rubric, common_mistakes: [{ id: "a", description: "clash" }], partial_min: 4 })).toEqual([
      "criterion and mistake ids must be unique",
      "partial_min exceeds the number of criteria",
    ]);
  });
});
