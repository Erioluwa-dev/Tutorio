import type { CriterionVerdict, GradingMode, Rubric } from "@tutorio/core";

// E-017: comparing the rubric Evaluator with human marks. Types shared by the loader, metrics, runner and report.

export const HUMAN_OUTCOMES = ["incorrect", "partially_correct", "correct"] as const;
export type HumanOutcome = (typeof HUMAN_OUTCOMES)[number];

/** What the AI can say: the three human outcomes, or nothing usable (which never moves mastery). */
export type AiOutcome = HumanOutcome | "insufficient_evidence";

export type CriteriaMarks = Readonly<Record<string, CriterionVerdict>>;

/** One CSV row: one marker's mark of one answer. */
export interface RubricEvalRow {
  /** 1-based data row number in the file, for error messages and reports (answer text never goes in a report). */
  row: number;
  questionId: string;
  prompt: string;
  rubric: Rubric;
  answer: string;
  humanOutcome: HumanOutcome;
  humanCriteria: CriteriaMarks | null;
  markerId: string;
  mode: GradingMode;
}

/** One distinct answer (same question and same text) with every marker's row for it. */
export interface EvalAnswer {
  /** Stable reference for reports: the row number of the first mark. */
  ref: number;
  questionId: string;
  prompt: string;
  rubric: Rubric;
  answer: string;
  mode: GradingMode;
  marks: readonly RubricEvalRow[];
}

/** An answer with the reference mark the AI is compared with, and the AI's grade. */
export interface ComparedAnswer {
  ref: number;
  questionId: string;
  reference: HumanOutcome;
  /** Per-criterion marks that every marker who gave that criterion agreed on. */
  referenceCriteria: CriteriaMarks;
  ai: AiOutcome;
  /** The Evaluator's per-criterion verdicts behind `ai`; null when it gave no usable judgement. */
  aiCriteria: CriteriaMarks | null;
}

/** D-32. Changing a number here changes the pass bar, so it takes a decision, not a refactor. */
export const D32_BAR = {
  minAgreement: 0.8,
  minKappa: 0.7,
  maxFalseCorrect: 0.05,
  minCriterionAgreement: 0.7,
  minAnswers: 60,
  minQuestions: 6,
} as const;
