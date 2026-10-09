import { z } from "zod";

/** Every agent returns the 03 contract; student-facing text lives inside `result`. */
function contract<R extends z.ZodType>(result: R) {
  return z.object({
    result,
    evidence: z.array(z.string()),
    confidence: z.number().min(0).max(1),
    identified_uncertainties: z.array(z.string()),
    recommended_next_action: z.enum(["teach", "practice", "prerequisite_check", "advance", "complete"]).nullable(),
  });
}

export const TeacherExplanationSchema = contract(z.object({ explanation: z.string().min(1) }));
export type TeacherExplanation = z.infer<typeof TeacherExplanationSchema>;

export const TeacherHintSchema = contract(z.object({ hint: z.string().min(1) }));
export type TeacherHint = z.infer<typeof TeacherHintSchema>;

/** Per-criterion verdicts only: the grade itself is computed in code by `gradeFromRubric`. */
export const EvaluatorSchema = contract(
  z.object({
    judgeable: z.boolean(),
    criteria: z.array(z.object({ id: z.string(), verdict: z.enum(["met", "partly_met", "not_met"]) })),
    mistakes_present: z.array(z.string()),
    reasoning_quality: z.string(),
    what_was_right: z.string(),
    what_was_wrong: z.string(),
  }),
);
export type EvaluatorOutput = z.infer<typeof EvaluatorSchema>;

export const ERROR_TYPES = ["conceptual", "procedural", "interpretation", "careless", "syntax_format", "unknown"] as const;
export type ErrorType = (typeof ERROR_TYPES)[number];

export const ErrorAnalyzerSchema = contract(
  z.object({
    error_type: z.enum(ERROR_TYPES),
    /** Must be a catalog id for the concept, or null. Anything else is discarded by the caller. */
    misconception_type_id: z.string().nullable(),
    explanation: z.string().min(1),
    next_correction: z.string(),
  }),
);
export type ErrorAnalyzerOutput = z.infer<typeof ErrorAnalyzerSchema>;

export const ROLES = {
  teach: "teacher.explain",
  reteach: "teacher.reteach",
  hint: "teacher.hint",
  evaluator: "evaluator",
  errorAnalyzer: "error_analyzer",
} as const;

/** Evaluator confidence below this escalates once, then yields insufficient_evidence. */
export const EVALUATOR_MIN_CONFIDENCE = 0.6;
