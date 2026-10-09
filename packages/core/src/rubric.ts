import { z } from "zod";

/**
 * How an answer of this kind is judged, whatever the subject. The Evaluator prompt carries the matching guidance,
 * so a question only names its profile and lists what is specific to it.
 */
export const RUBRIC_PROFILES = ["explain_concept", "worked_solution", "written_piece", "code", "apply_scenario"] as const;
export const RubricProfileSchema = z.enum(RUBRIC_PROFILES);
export type RubricProfile = z.infer<typeof RubricProfileSchema>;

export const RubricCriterionSchema = z.object({
  id: z.string().min(1),
  description: z.string().min(1),
});
export type RubricCriterion = z.infer<typeof RubricCriterionSchema>;

export const RubricMistakeSchema = z.object({
  id: z.string().min(1),
  description: z.string().min(1),
  /** Catalog misconception this mistake is evidence of, so feedback can target it without another LLM call. */
  misconception_id: z.string().min(1).optional(),
});
export type RubricMistake = z.infer<typeof RubricMistakeSchema>;

export const RubricSchema = z.object({
  profile: RubricProfileSchema,
  /** The ideas a full answer must contain, in any wording or order. */
  must_include: z.array(RubricCriterionSchema).min(1).max(6),
  /** Wrong ideas to look for; a present mistake caps the grade. */
  common_mistakes: z.array(RubricMistakeSchema),
  /** Examples of answers that sound plausible but earn nothing. */
  no_credit: z.array(z.string().min(1)),
  /** Criteria (partly met counts half in learning mode) needed for partially_correct. */
  partial_min: z.number().min(0.5),
});
export type Rubric = z.infer<typeof RubricSchema>;

/** Exam preparation grades more strictly than learning: no half credit, and a stated mistake forfeits partial credit. */
export type GradingMode = "learning" | "exam";

export type CriterionVerdict = "met" | "partly_met" | "not_met";

/** What the Evaluator decided per criterion; code turns it into the outcome so the grade is consistent and explainable. */
export interface RubricJudgement {
  criteria: Readonly<Record<string, CriterionVerdict>>;
  /** Ids of `common_mistakes` present in the answer. */
  mistakes: readonly string[];
}

export interface RubricGrade {
  outcome: "correct" | "partially_correct" | "incorrect" | "insufficient_evidence";
  met: string[];
  missed: string[];
  mistakes: string[];
}

export function gradeFromRubric(rubric: Rubric, judgement: RubricJudgement, mode: GradingMode): RubricGrade {
  const verdicts = rubric.must_include.map((c) => ({ id: c.id, verdict: judgement.criteria[c.id] }));
  const mistakeIds = new Set(rubric.common_mistakes.map((m) => m.id));
  const mistakes = [...new Set(judgement.mistakes)].filter((id) => mistakeIds.has(id));
  const met = verdicts.filter((v) => v.verdict === "met").map((v) => v.id);
  const missed = verdicts.filter((v) => v.verdict !== "met").map((v) => v.id);

  // A judgement that skips a criterion cannot be trusted to grade the answer.
  if (verdicts.some((v) => v.verdict === undefined)) return { outcome: "insufficient_evidence", met, missed, mistakes };

  const partlyWorth = mode === "exam" ? 0 : 0.5;
  const points = verdicts.reduce((sum, v) => sum + (v.verdict === "met" ? 1 : v.verdict === "partly_met" ? partlyWorth : 0), 0);
  const allMet = missed.length === 0;
  const hasMistake = mistakes.length > 0;

  let outcome: RubricGrade["outcome"];
  if (allMet && !hasMistake) outcome = "correct";
  else if (points >= rubric.partial_min && !(mode === "exam" && hasMistake)) outcome = "partially_correct";
  else outcome = "incorrect";
  return { outcome, met, missed, mistakes };
}

/** Structural problems in a rubric; empty when it is usable. */
export function rubricProblems(rubric: Rubric): string[] {
  const problems: string[] = [];
  const ids = [...rubric.must_include.map((c) => c.id), ...rubric.common_mistakes.map((m) => m.id)];
  if (new Set(ids).size !== ids.length) problems.push("criterion and mistake ids must be unique");
  if (rubric.partial_min > rubric.must_include.length) problems.push("partial_min exceeds the number of criteria");
  return problems;
}
