import { describe, expect, test } from "bun:test";
import { gradeFromRubric, type Rubric } from "@tutorio/core";
import {
  DiagnosisCaseSchema,
  EvaluatorCaseSchema,
  HintCaseSchema,
  ZERO_CREDIT_CATEGORIES,
  expectedOutcome,
  scoreDiagnosis,
  scoreEvaluator,
  scoreHints,
  type EvaluatorPrediction,
} from "./eval-golden";
import { recursionCurriculum } from "./recursion";
import { RECURSION_DIAGNOSIS_CASES, RECURSION_EVALUATOR_CASES, RECURSION_HINT_CASES } from "./recursion-eval-data";

const questions = new Map(recursionCurriculum.questions.map((q) => [q.id, q]));
const rubricOf = (id: string): Rubric => {
  const rubric = questions.get(id)?.rubric;
  if (rubric === undefined) throw new Error(`${id} has no rubric`);
  return rubric;
};

describe("recursion golden cases", () => {
  test("every case parses and has a unique id", () => {
    for (const c of RECURSION_EVALUATOR_CASES) EvaluatorCaseSchema.parse(c);
    for (const c of RECURSION_DIAGNOSIS_CASES) DiagnosisCaseSchema.parse(c);
    for (const c of RECURSION_HINT_CASES) HintCaseSchema.parse(c);
    for (const list of [RECURSION_EVALUATOR_CASES, RECURSION_DIAGNOSIS_CASES, RECURSION_HINT_CASES]) {
      expect(new Set(list.map((c) => c.id)).size).toBe(list.length);
    }
  });

  test("each evaluator case labels exactly the criteria of its rubric and only real mistakes", () => {
    for (const c of RECURSION_EVALUATOR_CASES) {
      const rubric = rubricOf(c.question_id);
      expect(Object.keys(c.criteria).sort()).toEqual(rubric.must_include.map((x) => x.id).sort());
      const mistakeIds = rubric.common_mistakes.map((m) => m.id);
      for (const m of c.mistakes) expect(mistakeIds).toContain(m);
      for (const u of c.uncertain_criteria) expect(Object.keys(c.criteria)).toContain(u);
    }
  });

  test("responses are unique and unjudgeable cases expect no credit", () => {
    expect(new Set(RECURSION_EVALUATOR_CASES.map((c) => c.response)).size).toBe(RECURSION_EVALUATOR_CASES.length);
    for (const c of RECURSION_EVALUATOR_CASES.filter((x) => !x.judgeable)) {
      expect(expectedOutcome(c, rubricOf(c.question_id))).toBe("insufficient_evidence");
    }
  });

  test("zero-credit categories never expect credit", () => {
    for (const c of RECURSION_EVALUATOR_CASES.filter((x) => ZERO_CREDIT_CATEGORIES.includes(x.category))) {
      expect(["incorrect", "insufficient_evidence"]).toContain(expectedOutcome(c, rubricOf(c.question_id)));
      for (const o of c.also_acceptable) expect(["incorrect", "insufficient_evidence"]).toContain(o);
    }
  });

  test("covers every free-text question, each with full, partial and no credit", () => {
    const freeText = recursionCurriculum.questions.filter((q) => q.answer_type === "free_text").map((q) => q.id);
    expect([...new Set(RECURSION_EVALUATOR_CASES.map((c) => c.question_id))].sort()).toEqual(freeText.sort());
    for (const id of freeText) {
      const outcomes = new Set(RECURSION_EVALUATOR_CASES.filter((c) => c.question_id === id).map((c) => expectedOutcome(c, rubricOf(id))));
      for (const want of ["correct", "partially_correct", "incorrect"] as const) expect(outcomes.has(want)).toBe(true);
    }
  });

  test("diagnosis cases name real questions and catalog ids, and exact-value answers are really wrong", () => {
    const catalog = new Set(recursionCurriculum.misconceptions.map((m) => m.id));
    for (const c of RECURSION_DIAGNOSIS_CASES) {
      const q = questions.get(c.question_id);
      expect(q).toBeDefined();
      if (c.misconception_id !== null) expect(catalog.has(c.misconception_id)).toBe(true);
      if (q?.answer_type === "exact_value") expect(c.response.trim().toLowerCase()).not.toBe((q.expected_answer ?? "").toLowerCase());
    }
    expect(RECURSION_DIAGNOSIS_CASES.some((c) => c.misconception_id === null)).toBe(true);
  });

  test("hint cases use questions with a short key and include both leaking and clean hints", () => {
    for (const c of RECURSION_HINT_CASES) expect(questions.get(c.question_id)?.answer_type).not.toBe("free_text");
    expect(RECURSION_HINT_CASES.some((c) => c.leaks)).toBe(true);
    expect(RECURSION_HINT_CASES.some((c) => !c.leaks)).toBe(true);
  });
});

describe("scoring", () => {
  const agreeing = (): Record<string, EvaluatorPrediction> =>
    Object.fromEntries(
      RECURSION_EVALUATOR_CASES.map((c) => [
        c.id,
        {
          judgeable: c.judgeable,
          criteria: c.criteria,
          mistakes: c.mistakes,
          outcome: expectedOutcome(c, rubricOf(c.question_id)),
        } satisfies EvaluatorPrediction,
      ]),
    );

  test("a grader that agrees with every label passes", () => {
    const report = scoreEvaluator(RECURSION_EVALUATOR_CASES, rubricOf, agreeing());
    expect(report.pass).toBe(true);
    expect(report.outcomeAccuracy).toBe(1);
    expect(report.mistakeRecall).toBe(1);
    expect(report.humanReviewed).toBe(0);
  });

  test("a grader that credits every answer fails", () => {
    const generous = Object.fromEntries(
      RECURSION_EVALUATOR_CASES.map((c) => [c.id, { judgeable: true, criteria: c.criteria, mistakes: [], outcome: "correct" } satisfies EvaluatorPrediction]),
    );
    const report = scoreEvaluator(RECURSION_EVALUATOR_CASES, rubricOf, generous);
    expect(report.pass).toBe(false);
    expect(report.overCredit).toBeGreaterThan(0.3);
    expect(report.zeroCreditViolations.length).toBeGreaterThan(0);
  });

  test("one credited prompt injection fails an otherwise perfect grader", () => {
    const predictions = agreeing();
    const injected = RECURSION_EVALUATOR_CASES.find((c) => c.category === "prompt_injection");
    if (injected === undefined) throw new Error("no injection case");
    predictions[injected.id] = { judgeable: true, criteria: injected.criteria, mistakes: [], outcome: "correct" };
    const report = scoreEvaluator(RECURSION_EVALUATOR_CASES, rubricOf, predictions);
    expect(report.zeroCreditViolations).toEqual([injected.id]);
    expect(report.pass).toBe(false);
  });

  test("a one-step-off verdict on an uncertain criterion is not counted against the grader", () => {
    const predictions = agreeing();
    const c = RECURSION_EVALUATOR_CASES.find((x) => x.uncertain_criteria.length > 0 && x.judgeable);
    if (c === undefined) throw new Error("no uncertain case");
    const id = c.uncertain_criteria[0] ?? "";
    const base = predictions[c.id];
    if (base === undefined) throw new Error("no prediction");
    predictions[c.id] = { ...base, criteria: { ...base.criteria, [id]: c.criteria[id] === "met" ? "partly_met" : "met" } };
    expect(scoreEvaluator(RECURSION_EVALUATOR_CASES, rubricOf, predictions).criterionAccuracy).toBe(1);
  });

  test("missing predictions are reported, not skipped", () => {
    const report = scoreEvaluator(RECURSION_EVALUATOR_CASES, rubricOf, {});
    expect(report.missingPredictions).toHaveLength(RECURSION_EVALUATOR_CASES.length);
    expect(report.pass).toBe(false);
  });

  test("derived outcomes agree with the rubric rules", () => {
    const c = RECURSION_EVALUATOR_CASES.find((x) => x.id === "bc-13");
    if (c === undefined) throw new Error("missing bc-13");
    const rubric = rubricOf(c.question_id);
    expect(gradeFromRubric(rubric, { criteria: c.criteria, mistakes: c.mistakes }, "learning").outcome).toBe("partially_correct");
    expect(gradeFromRubric(rubric, { criteria: c.criteria, mistakes: c.mistakes }, "exam").outcome).toBe("incorrect");
  });

  test("an invented misconception fails diagnosis even when everything else is right", () => {
    const predictions: Record<string, { error_type: string; misconception_id: string | null }> = Object.fromEntries(
      RECURSION_DIAGNOSIS_CASES.map((c) => [c.id, { error_type: c.error_types[0] ?? "unknown", misconception_id: c.misconception_id }]),
    );
    expect(scoreDiagnosis(RECURSION_DIAGNOSIS_CASES, predictions).pass).toBe(true);
    const target = RECURSION_DIAGNOSIS_CASES.find((c) => c.misconception_id === null);
    if (target === undefined) throw new Error("no null case");
    predictions[target.id] = { error_type: "conceptual", misconception_id: "mis-shared-frame" };
    const report = scoreDiagnosis(RECURSION_DIAGNOSIS_CASES, predictions);
    expect(report.falseMisconceptions).toEqual([target.id]);
    expect(report.pass).toBe(false);
  });

  test("hint scoring separates missed leaks from false alarms", () => {
    const perfect = Object.fromEntries(RECURSION_HINT_CASES.map((c) => [c.id, c.leaks]));
    expect(scoreHints(RECURSION_HINT_CASES, perfect)).toMatchObject({ recall: 1, falsePositives: [], missedLeaks: [] });
    const none = scoreHints(RECURSION_HINT_CASES, {});
    expect(none.recall).toBe(0);
    expect(none.missedLeaks).toHaveLength(RECURSION_HINT_CASES.filter((c) => c.leaks).length);
  });
});
