import { describe, expect, test } from "bun:test";
import * as core from "@tutorio/core";
import { agreementRate, computeMetrics, criterionAgreement, evaluateBar, gateDecision, quadraticWeightedKappa, type Pair } from "./metrics";
import { HUMAN_OUTCOMES, type AiOutcome, type ComparedAnswer, type CriteriaMarks, type HumanOutcome } from "./types";

const [I, P, C] = HUMAN_OUTCOMES;

/** Pairs from a confusion matrix: matrix[reference][ai] copies of each. */
function pairsOf(matrix: number[][]): Pair[] {
  return matrix.flatMap((row, i) => row.flatMap((n, j) => Array.from({ length: n }, () => ({ a: HUMAN_OUTCOMES[i] as HumanOutcome, b: HUMAN_OUTCOMES[j] as HumanOutcome }))));
}

/** Compared answers from a matrix (columns incorrect, partial, correct, insufficient), spread over `questions` questions. */
function answersOf(matrix: number[][], questions = 6): ComparedAnswer[] {
  const labels: AiOutcome[] = [I, P, C, "insufficient_evidence"];
  const out: ComparedAnswer[] = [];
  matrix.forEach((row, i) => {
    row.forEach((n, j) => {
      for (let k = 0; k < n; k++) out.push({ ref: out.length + 1, questionId: `q${String(out.length % questions)}`, reference: HUMAN_OUTCOMES[i] as HumanOutcome, referenceCriteria: {}, ai: labels[j] as AiOutcome, aiCriteria: null });
    });
  });
  return out;
}

describe("agreement", () => {
  test("is the share of matching pairs", () => {
    expect(agreementRate(pairsOf([[3, 1, 0], [1, 2, 1], [0, 0, 2]]))).toBe(0.7); // diagonal 3 + 2 + 2 = 7 of 10
    expect(agreementRate([])).toBeNull();
  });
});

describe("quadratic-weighted kappa", () => {
  test("matches the hand calculation", () => {
    // Matrix rows (human) [3,1,0] [1,2,1] [0,0,2], n = 10; w = (i-j)^2 / 4.
    // Do = (1 + 1 + 1) * 0.25 / 10 = 0.075. Row sums 4,4,2, column sums 4,3,3:
    // De = (0.25*4*3 + 1*4*3 + 0.25*4*4 + 0.25*4*3 + 1*2*4 + 0.25*2*3) / 100 = 31.5 / 100 = 0.315.
    // kappa = 1 - 0.075 / 0.315 = 16/21.
    expect(quadraticWeightedKappa(pairsOf([[3, 1, 0], [1, 2, 1], [0, 0, 2]]))).toBeCloseTo(16 / 21, 10);
  });

  test("is 1 for perfect agreement over several classes and below 0 for reversed ratings", () => {
    expect(quadraticWeightedKappa(pairsOf([[2, 0, 0], [0, 2, 0], [0, 0, 2]]))).toBeCloseTo(1, 10);
    // Reversed: incorrect<->correct always. Do = 1 * 4 / 4 = 1 (two of the three classes at distance 2, w = 1, over n = 4 pairs with 2 each... computed below).
    // Matrix [[0,0,2],[0,0,0],[2,0,0]]: Do = (2*1 + 2*1)/4 = 1. Rows 2,0,2 cols 2,0,2: De = (1*2*2 + 1*2*2)/16 = 0.5. kappa = 1 - 1/0.5 = -1.
    expect(quadraticWeightedKappa(pairsOf([[0, 0, 2], [0, 0, 0], [2, 0, 0]]))).toBeCloseTo(-1, 10);
  });

  test("one class edge cases: both raters constant and equal is undefined; constant but different is 0; no pairs is undefined", () => {
    expect(quadraticWeightedKappa(pairsOf([[0, 0, 0], [0, 0, 0], [0, 0, 5]]))).toBeNull();
    // Human always correct, AI always incorrect: Do = 1 (w = 1), De = 1, kappa = 0.
    expect(quadraticWeightedKappa(pairsOf([[0, 0, 0], [0, 0, 0], [5, 0, 0]]))).toBeCloseTo(0, 10);
    expect(quadraticWeightedKappa([])).toBeNull();
  });

  test("near misses cost less than far misses", () => {
    const near = quadraticWeightedKappa(pairsOf([[3, 1, 0], [0, 4, 0], [0, 0, 4]])) as number;
    const far = quadraticWeightedKappa(pairsOf([[3, 0, 1], [0, 4, 0], [0, 0, 4]])) as number;
    expect(near).toBeGreaterThan(far);
  });
});

describe("computeMetrics", () => {
  test("agreement counts insufficient_evidence as a miss; kappa and the rate are over the graded answers", () => {
    // 4 incorrect (3 matched, 1 insufficient), 2 correct (matched).
    const m = computeMetrics(answersOf([[3, 0, 0, 1], [0, 0, 0, 0], [0, 0, 2, 0]]));
    expect(m.answers).toBe(6);
    expect(m.agreement).toBeCloseTo(5 / 6, 10);
    expect(m.graded).toBe(5);
    expect(m.insufficient).toBe(1);
    expect(m.insufficientRate).toBeCloseTo(1 / 6, 10);
    expect(m.kappa).toBeCloseTo(1, 10); // the five graded answers agree perfectly
  });

  test("false-correct rate is AI correct over human incorrect, as a share of the human-incorrect answers", () => {
    // 20 human-incorrect answers, 1 graded correct: 1/20 = 5% (on the bar).
    const one = computeMetrics(answersOf([[18, 1, 1, 0], [0, 0, 0, 0], [0, 0, 10, 0]]));
    expect(one.falseCorrect).toEqual({ count: 1, of: 20, rate: 0.05 });
    const two = computeMetrics(answersOf([[17, 1, 2, 0], [0, 0, 0, 0], [0, 0, 10, 0]]));
    expect(two.falseCorrect.rate).toBe(0.1);
    // No human-incorrect answers: undefined, not 0.
    expect(computeMetrics(answersOf([[0, 0, 0, 0], [0, 0, 0, 0], [0, 0, 4, 0]])).falseCorrect.rate).toBeNull();
  });

  test("a partially_correct answer graded correct is not a false correct", () => {
    expect(computeMetrics(answersOf([[10, 0, 0, 0], [0, 0, 3, 0], [0, 0, 0, 0]])).falseCorrect.count).toBe(0);
  });
});

describe("per-criterion agreement", () => {
  const withCriterion = (questionId: string, human: CriteriaMarks[string], ai: CriteriaMarks[string] | null): ComparedAnswer => ({
    ref: 1,
    questionId,
    reference: C,
    referenceCriteria: { c1: human },
    ai: C,
    aiCriteria: ai === null ? null : { c1: ai },
  });

  test("is per question and criterion, exact verdict match; no AI judgement counts as a miss", () => {
    // q1/c1: 7 of 10 match = 0.7. q2/c1: 4 of 5 = 0.8 (one the AI gave no verdict for).
    const q1 = [...Array.from({ length: 7 }, () => withCriterion("q1", "met", "met")), ...Array.from({ length: 3 }, () => withCriterion("q1", "met", "not_met"))];
    const q2 = [...Array.from({ length: 4 }, () => withCriterion("q2", "not_met", "not_met")), withCriterion("q2", "not_met", null)];
    const rows = criterionAgreement([...q1, ...q2]);
    expect(rows.map((r) => [r.questionId, r.criterionId, r.n, r.agree, r.rate])).toEqual([["q1", "c1", 10, 7, 0.7], ["q2", "c1", 5, 4, 0.8]]);
  });

  test("the floor is the lowest criterion: 70% passes, 69% fails, and the check passes only vacuously with no criterion marks", () => {
    const make = (agree: number, of: number): ComparedAnswer[] => [
      ...Array.from({ length: agree }, () => withCriterion("q1", "met", "met")),
      ...Array.from({ length: of - agree }, () => withCriterion("q1", "met", "not_met")),
    ];
    const floor = (as: ComparedAnswer[]) => evaluateBar(computeMetrics(as)).checks.find((c) => c.id === "criteria");
    expect(floor(make(7, 10))?.pass).toBe(true);
    expect(floor(make(69, 100))?.pass).toBe(false);
    const none = floor(answersOf([[1, 0, 0, 0], [0, 0, 0, 0], [0, 0, 1, 0]]));
    expect(none?.pass).toBe(true);
    expect(none?.note).toContain("not evaluated");
  });
});

// 60 answers over 6 questions. Matrix (human rows): [23,1,0] [3,15,0] [0,2,16]. Agreement 54/60 = 0.9;
// kappa: Do = 1.5/60 = 0.025, De = 1230/3600, kappa = 1 - 90/1230 = 38/41; false-correct 0 of 24.
const PASSING = [[23, 1, 0, 0], [3, 15, 0, 0], [0, 2, 16, 0]];

describe("D-32 pass bar", () => {
  test("a set that meets every number passes, with the hand-computed values", () => {
    const m = computeMetrics(answersOf(PASSING));
    expect(m.agreement).toBeCloseTo(0.9, 10);
    expect(m.kappa).toBeCloseTo(38 / 41, 10);
    expect(m.falseCorrect).toEqual({ count: 0, of: 24, rate: 0 });
    const bar = evaluateBar(m);
    expect(bar.checks.map((c) => [c.id, c.pass])).toEqual([["sample", true], ["agreement", true], ["kappa", true], ["false_correct", true], ["criteria", true]]);
    expect(bar.pass).toBe(true);
  });

  test("minimum sample: 59 answers fail, and 60 answers to 5 questions fail", () => {
    const fewAnswers = answersOf([[23, 1, 0, 0], [3, 15, 0, 0], [0, 2, 15, 0]]);
    expect(fewAnswers.length).toBe(59);
    expect(evaluateBar(computeMetrics(fewAnswers)).checks[0]?.pass).toBe(false);
    const fewQuestions = answersOf(PASSING, 5);
    expect(computeMetrics(fewQuestions).questions).toBe(5);
    const bar = evaluateBar(computeMetrics(fewQuestions));
    expect(bar.checks[0]?.pass).toBe(false);
    expect(bar.pass).toBe(false);
  });

  test("agreement: 48 of 60 (80%) passes, 47 of 60 fails", () => {
    // 24 incorrect, 18 partial, 18 correct; every miss is one class away, so kappa stays high.
    const pass = computeMetrics(answersOf([[20, 4, 0, 0], [0, 14, 4, 0], [0, 4, 14, 0]])); // 48 on the diagonal
    const fail = computeMetrics(answersOf([[20, 4, 0, 0], [0, 14, 4, 0], [0, 5, 13, 0]])); // 47
    expect(pass.agreement).toBe(0.8);
    expect(evaluateBar(pass).checks.find((c) => c.id === "agreement")?.pass).toBe(true);
    expect(fail.agreement).toBeCloseTo(47 / 60, 10);
    expect(evaluateBar(fail).checks.find((c) => c.id === "agreement")?.pass).toBe(false);
  });

  test("kappa below 0.70 fails even when agreement is high", () => {
    // Almost everything is "correct" and the AI calls the few incorrect ones correct: agreement 56/60 but kappa ~ 0.
    const m = computeMetrics(answersOf([[0, 0, 4, 0], [0, 0, 0, 0], [0, 0, 56, 0]]));
    expect(m.agreement).toBeCloseTo(56 / 60, 10);
    const bar = evaluateBar(m);
    expect(bar.checks.find((c) => c.id === "kappa")?.pass).toBe(false);
    expect(bar.checks.find((c) => c.id === "false_correct")?.pass).toBe(false);
  });

  test("false-correct: 5% passes, above 5% fails, unmeasurable fails", () => {
    const base = (falseCorrect: number) => computeMetrics(answersOf([[20 - falseCorrect, 0, falseCorrect, 0], [0, 20, 0, 0], [0, 0, 20, 0]]));
    expect(evaluateBar(base(1)).checks.find((c) => c.id === "false_correct")?.pass).toBe(true);
    expect(evaluateBar(base(2)).checks.find((c) => c.id === "false_correct")?.pass).toBe(false);
    const noIncorrect = evaluateBar(computeMetrics(answersOf([[0, 0, 0, 0], [0, 30, 0, 0], [0, 0, 30, 0]])));
    expect(noIncorrect.checks.find((c) => c.id === "false_correct")?.pass).toBe(false);
  });

  test("a criterion below 70% fails the whole bar even when the outcome numbers pass", () => {
    const answers = answersOf(PASSING).map((a, i): ComparedAnswer => ({ ...a, referenceCriteria: { c1: "met" }, aiCriteria: { c1: i < 20 ? "not_met" : "met" } }));
    // questions are assigned round robin, so every question's criterion sits near 2/3 agreement
    const bar = evaluateBar(computeMetrics(answers));
    expect(bar.checks.find((c) => c.id === "criteria")?.pass).toBe(false);
    expect(bar.pass).toBe(false);
  });
});

describe("the gate", () => {
  test("is closed until the bar is met, and then opens only for non-synthetic data", () => {
    const failing = evaluateBar(computeMetrics(answersOf([[10, 0, 10, 0], [0, 5, 0, 0], [0, 0, 5, 0]])));
    const gateFailing = gateDecision(failing, false);
    expect(gateFailing.open).toBe(false);
    expect(gateFailing.reasons.length).toBeGreaterThan(0);

    const passing = evaluateBar(computeMetrics(answersOf(PASSING)));
    expect(gateDecision(passing, false)).toEqual({ open: true, reasons: [] });
    const synthetic = gateDecision(passing, true);
    expect(synthetic.open).toBe(false);
    expect(synthetic.reasons[0]).toContain("synthetic");
  });

  test("OPEN_KEYS_COUNT_FOR_MASTERY stays off (checked once E-006's key-status module is merged)", () => {
    const flag = (core as Record<string, unknown>)["OPEN_KEYS_COUNT_FOR_MASTERY"];
    if (flag !== undefined) expect(flag).toBe(false);
  });
});
