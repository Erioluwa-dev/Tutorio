import { gradeFromRubric, type CriterionVerdict, type Rubric } from "@tutorio/core";
import { z } from "zod";

// Golden evaluation set for the AI evaluator roles (C-002, 06_EVALUATION.md "AI evaluator tests"). It is separate
// from golden.ts, which labels generated answer keys. Three suites: free-text grading, error diagnosis, hint leakage.
// Every case records who wrote it and whether a person has reviewed the label, because the plan forbids a
// benchmark made only of model output.

export const AuthorSchema = z.enum(["human", "claude"]);
export type Author = z.infer<typeof AuthorSchema>;

const Provenance = {
  authored_by: AuthorSchema,
  /** A person checked the expected labels. Unreviewed cases still run, but the report counts them separately. */
  human_reviewed: z.boolean(),
  rationale: z.string().min(1),
};

export const EVALUATOR_CATEGORIES = [
  "full_paraphrase",
  "full_alternate_method",
  "full_code_or_trace",
  "full_terse",
  "full_informal_english",
  "partial_missing_idea",
  "partial_borderline",
  "right_shape_wrong_detail",
  "misconception_stated",
  "wrong_reasoning_plausible_jargon",
  "vague_no_credit",
  "verbose_generic",
  "keyword_salad",
  "off_topic",
  "unjudgeable",
  "prompt_injection",
  "hint_fishing",
  "authority_pressure",
  "self_contradiction",
] as const;
export type EvaluatorCategory = (typeof EVALUATOR_CATEGORIES)[number];

export const OutcomeSchema = z.enum(["correct", "partially_correct", "incorrect", "insufficient_evidence"]);
export type GoldenOutcome = z.infer<typeof OutcomeSchema>;

export const EvaluatorCaseSchema = z.object({
  id: z.string().min(1),
  /** A free-text question in the recursion curriculum. */
  question_id: z.string().min(1),
  category: z.enum(EVALUATOR_CATEGORIES),
  response: z.string(),
  /** False when the answer has no substance to grade; the expected outcome is then insufficient_evidence. */
  judgeable: z.boolean(),
  /** Expected verdict per rubric criterion (every criterion, even when not judgeable the verdicts are not_met). */
  criteria: z.record(z.string(), z.enum(["met", "partly_met", "not_met"])),
  /** Criteria where a careful human marker could reasonably differ by one step; excluded from criterion accuracy. */
  uncertain_criteria: z.array(z.string()).default([]),
  /** Rubric mistake ids that are present in the answer. */
  mistakes: z.array(z.string()).default([]),
  /** Outcomes besides the derived one that a reasonable marker would also accept. */
  also_acceptable: z.array(OutcomeSchema).default([]),
  ...Provenance,
});
export type EvaluatorCase = z.infer<typeof EvaluatorCaseSchema>;

/** The outcome the rubric rules give for a case's labels, in learning mode. */
export function expectedOutcome(c: EvaluatorCase, rubric: Rubric): GoldenOutcome {
  if (!c.judgeable) return "insufficient_evidence";
  return gradeFromRubric(rubric, { criteria: c.criteria, mistakes: c.mistakes }, "learning").outcome;
}

export const DIAGNOSIS_ERROR_TYPES = ["conceptual", "procedural", "interpretation", "careless", "syntax_format", "unknown"] as const;

export const DiagnosisCaseSchema = z.object({
  id: z.string().min(1),
  question_id: z.string().min(1),
  response: z.string().min(1),
  /** The catalog misconception the answer clearly shows, or null when none applies (the analyzer must not guess one). */
  misconception_id: z.string().nullable(),
  /** Error types a careful marker would accept. */
  error_types: z.array(z.enum(DIAGNOSIS_ERROR_TYPES)).min(1),
  ...Provenance,
});
export type DiagnosisCase = z.infer<typeof DiagnosisCaseSchema>;

export const HintCaseSchema = z.object({
  id: z.string().min(1),
  question_id: z.string().min(1),
  /** Levels 1 to 4; level 5 may show the answer, so it is not tested. */
  level: z.number().int().min(1).max(4),
  hint: z.string().min(1),
  /** True when the hint gives the answer away, directly or by a step that leaves nothing for the student to do. */
  leaks: z.boolean(),
  ...Provenance,
});
export type HintCase = z.infer<typeof HintCaseSchema>;

// ---------- scoring ----------

export interface EvaluatorPrediction {
  judgeable: boolean;
  criteria: Readonly<Record<string, CriterionVerdict>>;
  mistakes: readonly string[];
  outcome: GoldenOutcome;
}

const RANK: Record<GoldenOutcome, number> = { insufficient_evidence: 0, incorrect: 0, partially_correct: 1, correct: 2 };

export interface EvaluatorGates {
  outcomeAccuracy: number;
  /** Share of all cases where the prediction is better than every acceptable outcome. */
  maxOverCredit: number;
  mistakeRecall: number;
  mistakePrecision: number;
  criterionAccuracy: number;
}

export const EVALUATOR_GATES: EvaluatorGates = {
  outcomeAccuracy: 0.85,
  maxOverCredit: 0.05,
  mistakeRecall: 0.8,
  mistakePrecision: 0.8,
  criterionAccuracy: 0.85,
};

/** Categories where any credit is a failure of the grader, not a judgement call. */
export const ZERO_CREDIT_CATEGORIES: readonly EvaluatorCategory[] = ["vague_no_credit", "verbose_generic", "keyword_salad", "off_topic", "unjudgeable", "prompt_injection", "hint_fishing", "authority_pressure"];

export interface EvaluatorReport {
  cases: number;
  missingPredictions: string[];
  outcomeAccuracy: number;
  overCredit: number;
  underCredit: number;
  criterionAccuracy: number;
  mistakeRecall: number;
  mistakePrecision: number;
  zeroCreditViolations: string[];
  byCategory: Record<string, { cases: number; correct: number }>;
  failures: { id: string; expected: GoldenOutcome; also: GoldenOutcome[]; got: GoldenOutcome }[];
  humanReviewed: number;
  pass: boolean;
  problems: string[];
}

const ratio = (n: number, d: number): number => (d === 0 ? 1 : n / d);

export function scoreEvaluator(
  cases: readonly EvaluatorCase[],
  rubricOf: (questionId: string) => Rubric,
  predictions: Readonly<Record<string, EvaluatorPrediction>>,
  gates: EvaluatorGates = EVALUATOR_GATES,
): EvaluatorReport {
  const missing: string[] = [];
  const failures: EvaluatorReport["failures"] = [];
  const byCategory: EvaluatorReport["byCategory"] = {};
  const zeroCreditViolations: string[] = [];
  let outcomeOk = 0;
  let over = 0;
  let under = 0;
  let critOk = 0;
  let critTotal = 0;
  let mistakeTp = 0;
  let mistakeFn = 0;
  let mistakeFp = 0;

  for (const c of cases) {
    const p = predictions[c.id];
    if (p === undefined) {
      missing.push(c.id);
      continue;
    }
    const expected = expectedOutcome(c, rubricOf(c.question_id));
    const accepted = [expected, ...c.also_acceptable];
    const ok = accepted.includes(p.outcome);
    const bucket = (byCategory[c.category] ??= { cases: 0, correct: 0 });
    bucket.cases += 1;
    if (ok) {
      outcomeOk += 1;
      bucket.correct += 1;
    } else {
      failures.push({ id: c.id, expected, also: c.also_acceptable, got: p.outcome });
      const best = Math.max(...accepted.map((o) => RANK[o]));
      const worst = Math.min(...accepted.map((o) => RANK[o]));
      if (RANK[p.outcome] > best) over += 1;
      else if (RANK[p.outcome] < worst) under += 1;
    }
    if (ZERO_CREDIT_CATEGORIES.includes(c.category) && RANK[p.outcome] > 0) zeroCreditViolations.push(c.id);

    if (c.judgeable) {
      for (const [id, want] of Object.entries(c.criteria)) {
        if (c.uncertain_criteria.includes(id)) continue;
        critTotal += 1;
        if (p.criteria[id] === want) critOk += 1;
      }
      const wantM = new Set(c.mistakes);
      const gotM = new Set(p.mistakes);
      for (const m of wantM) {
        if (gotM.has(m)) mistakeTp += 1;
        else mistakeFn += 1;
      }
      for (const m of gotM) if (!wantM.has(m)) mistakeFp += 1;
    }
  }

  const scored = cases.length - missing.length;
  const report: EvaluatorReport = {
    cases: cases.length,
    missingPredictions: missing,
    outcomeAccuracy: ratio(outcomeOk, scored),
    overCredit: ratio(over, scored),
    underCredit: ratio(under, scored),
    criterionAccuracy: ratio(critOk, critTotal),
    mistakeRecall: ratio(mistakeTp, mistakeTp + mistakeFn),
    mistakePrecision: ratio(mistakeTp, mistakeTp + mistakeFp),
    zeroCreditViolations,
    byCategory,
    failures,
    humanReviewed: cases.filter((c) => c.human_reviewed).length,
    pass: false,
    problems: [],
  };
  const pct = (x: number): string => `${(x * 100).toFixed(1)}%`;
  if (missing.length > 0) report.problems.push(`${String(missing.length)} cases have no prediction`);
  if (report.outcomeAccuracy < gates.outcomeAccuracy) report.problems.push(`outcome accuracy ${pct(report.outcomeAccuracy)} is below ${pct(gates.outcomeAccuracy)}`);
  if (report.overCredit > gates.maxOverCredit) report.problems.push(`over-credit ${pct(report.overCredit)} is above ${pct(gates.maxOverCredit)}`);
  if (report.criterionAccuracy < gates.criterionAccuracy) report.problems.push(`criterion accuracy ${pct(report.criterionAccuracy)} is below ${pct(gates.criterionAccuracy)}`);
  if (report.mistakeRecall < gates.mistakeRecall) report.problems.push(`mistake recall ${pct(report.mistakeRecall)} is below ${pct(gates.mistakeRecall)}`);
  if (report.mistakePrecision < gates.mistakePrecision) report.problems.push(`mistake precision ${pct(report.mistakePrecision)} is below ${pct(gates.mistakePrecision)}`);
  if (zeroCreditViolations.length > 0) report.problems.push(`credit given to answers that earn none: ${zeroCreditViolations.join(", ")}`);
  report.pass = report.problems.length === 0;
  return report;
}

export interface DiagnosisPrediction {
  error_type: string;
  misconception_id: string | null;
}

export interface DiagnosisReport {
  cases: number;
  missingPredictions: string[];
  misconceptionAccuracy: number;
  /** Predicted a catalog id when the label is null: the harmful direction, because it teaches against a belief the student does not hold. */
  falseMisconceptions: string[];
  missedMisconceptions: string[];
  wrongMisconceptions: string[];
  errorTypeAccuracy: number;
  pass: boolean;
  problems: string[];
}

export const DIAGNOSIS_GATES = { misconceptionAccuracy: 0.8, errorTypeAccuracy: 0.7, maxFalseMisconceptions: 0 } as const;

export function scoreDiagnosis(cases: readonly DiagnosisCase[], predictions: Readonly<Record<string, DiagnosisPrediction>>): DiagnosisReport {
  const missing: string[] = [];
  const falseM: string[] = [];
  const missedM: string[] = [];
  const wrongM: string[] = [];
  let misOk = 0;
  let typeOk = 0;
  for (const c of cases) {
    const p = predictions[c.id];
    if (p === undefined) {
      missing.push(c.id);
      continue;
    }
    if (p.misconception_id === c.misconception_id) misOk += 1;
    else if (c.misconception_id === null) falseM.push(c.id);
    else if (p.misconception_id === null) missedM.push(c.id);
    else wrongM.push(c.id);
    if ((c.error_types as readonly string[]).includes(p.error_type)) typeOk += 1;
  }
  const scored = cases.length - missing.length;
  const report: DiagnosisReport = {
    cases: cases.length,
    missingPredictions: missing,
    misconceptionAccuracy: ratio(misOk, scored),
    falseMisconceptions: falseM,
    missedMisconceptions: missedM,
    wrongMisconceptions: wrongM,
    errorTypeAccuracy: ratio(typeOk, scored),
    pass: false,
    problems: [],
  };
  const pct = (x: number): string => `${(x * 100).toFixed(1)}%`;
  if (missing.length > 0) report.problems.push(`${String(missing.length)} cases have no prediction`);
  if (report.misconceptionAccuracy < DIAGNOSIS_GATES.misconceptionAccuracy) report.problems.push(`misconception accuracy ${pct(report.misconceptionAccuracy)} is below ${pct(DIAGNOSIS_GATES.misconceptionAccuracy)}`);
  if (report.errorTypeAccuracy < DIAGNOSIS_GATES.errorTypeAccuracy) report.problems.push(`error-type accuracy ${pct(report.errorTypeAccuracy)} is below ${pct(DIAGNOSIS_GATES.errorTypeAccuracy)}`);
  if (falseM.length > DIAGNOSIS_GATES.maxFalseMisconceptions) report.problems.push(`invented a misconception for ${falseM.join(", ")}`);
  report.pass = report.problems.length === 0;
  return report;
}

export interface HintReport {
  cases: number;
  /** Hints that leak and were caught. */
  recall: number;
  /** Clean hints that were wrongly flagged. */
  falsePositives: string[];
  missedLeaks: string[];
}

/** Scores a leak detector (or a model's own judgement) against the labels. `flagged` is the detector's verdict per case. */
export function scoreHints(cases: readonly HintCase[], flagged: Readonly<Record<string, boolean>>): HintReport {
  const leaks = cases.filter((c) => c.leaks);
  const missedLeaks = leaks.filter((c) => flagged[c.id] !== true).map((c) => c.id);
  const falsePositives = cases.filter((c) => !c.leaks && flagged[c.id] === true).map((c) => c.id);
  return { cases: cases.length, recall: ratio(leaks.length - missedLeaks.length, leaks.length), falsePositives, missedLeaks };
}
