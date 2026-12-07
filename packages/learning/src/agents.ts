import { z } from "zod";
import { TeacherVisualSchema } from "@tutorio/core";
import { ComplexitySchema } from "./complexity";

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

/**
 * Faded worked example for a concept the learner has not started (R-010): a fully worked example, then a similar
 * problem worked to all but its last step. It accompanies the ordinary explanation. The completion is a self-check,
 * never graded: its final step is model-written and unverified, so it cannot be evidence.
 */
export const WorkedExampleSchema = z.object({
  worked_example: z.object({ problem: z.string().min(1), steps: z.array(z.string().min(1)).min(2).max(6) }),
  completion: z.object({ problem: z.string().min(1), shown_steps: z.array(z.string().min(1)).min(1).max(5), final_step: z.string().min(1) }),
});
export type WorkedExample = z.infer<typeof WorkedExampleSchema>;
export const TeacherWorkedSchema = contract(WorkedExampleSchema);

export const TeacherHintSchema = contract(z.object({ hint: z.string().min(1) }));
export type TeacherHint = z.infer<typeof TeacherHintSchema>;

/** One Socratic Tutor turn: a guiding reply, never the answer (see 03_AI_ORCHESTRATION.md). */
export const TutorReplySchema = contract(
  z.object({
    reply: z.string().min(1),
    /** A listed mistake the student's own message clearly shows (R-011), or null. Checked against the catalogue in code. */
    observed_misconception_id: z.string().nullable(),
  }),
);
export type TutorReply = z.infer<typeof TutorReplySchema>;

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

// Course generation (D-8). Schemas stay flat with no nullable fields: empty strings and arrays mean "none",
// which structured-output providers handle more reliably than optional or union types.

export const PlannerSchema = contract(
  z.object({
    domain: z.enum(["programming", "math", "physics", "chemistry", "communication", "computing", "social_studies", "other"]),
    /** Non-empty when the request is not a learnable topic or must not be taught. */
    refusal: z.string(),
    canonical_topic: z.string(),
    title: z.string(),
    concepts: z.array(
      z.object({
        key: z.string(),
        name: z.string(),
        description: z.string(),
        prerequisite_keys: z.array(z.string()),
        difficulty: z.number().int(),
        /** light, normal or hard; anything else reads as normal. Code maps it to a tier (`tierForComplexity`). */
        complexity: ComplexitySchema,
        misconceptions: z.array(z.object({ key: z.string(), description: z.string() })),
      }),
    ),
  }),
);
export type PlannerOutput = z.infer<typeof PlannerSchema>;

export const ExaminerSchema = contract(
  z.object({
    questions: z.array(
      z.object({
        kind: z.enum(["multiple_choice", "exact_value", "free_text"]),
        prompt: z.string(),
        options: z.array(z.object({ id: z.string(), text: z.string() })),
        answer: z.string(),
        hints: z.array(z.string()),
        difficulty: z.number().int(),
        is_transfer: z.boolean(),
        wrong_answer_misconceptions: z.array(z.object({ answer: z.string(), misconception_key: z.string() })),
        rubric_criteria: z.array(z.object({ id: z.string(), description: z.string() })),
        rubric_mistakes: z.array(z.object({ id: z.string(), description: z.string(), misconception_key: z.string() })),
        rubric_no_credit: z.array(z.string()),
        rubric_partial_min: z.number(),
        run_code: z.string(),
        run_language: z.enum(["python", "c", "sql", "javascript"]),
      }),
    ),
  }),
);
export type ExaminerOutput = z.infer<typeof ExaminerSchema>;

/**
 * Question templates for maths: the model writes expressions, never the key. The shape is flat (arrays instead of
 * records, empty string for "none") for structured-output providers; `templateFromAuthored` rebuilds the core format.
 */
export const TemplateAuthorSchema = contract(
  z.object({
    templates: z.array(
      z.object({
        id: z.string(),
        kind: z.enum(["multiple_choice", "exact_value"]),
        prompt: z.string(),
        is_transfer: z.boolean(),
        difficulty: z.number().int(),
        params: z.array(
          z.object({ name: z.string(), type: z.enum(["int", "decimal"]), min: z.number(), max: z.number(), decimals: z.number().int(), nonzero: z.boolean() }),
        ),
        derived: z.array(z.object({ name: z.string(), expr: z.string() })),
        answer_expr: z.string(),
        answer_format: z.enum(["integer", "decimal", "fraction"]),
        answer_decimals: z.number().int(),
        answer_unit: z.string(),
        distractors: z.array(z.object({ misconception_key: z.string(), expr: z.string() })),
        tolerance_rel: z.number(),
        hints: z.array(z.string()),
      }),
    ),
  }),
);
export type TemplateAuthorOutput = z.infer<typeof TemplateAuthorSchema>;

/** Descriptive subjects: every question cites the fact card it comes from and the words in it that state the answer. */
export const FactExaminerSchema = contract(
  z.object({
    questions: z.array(
      z.object({
        card_id: z.string(),
        span: z.string(),
        prompt: z.string(),
        options: z.array(z.object({ id: z.string(), text: z.string() })),
        answer: z.string(),
        hints: z.array(z.string()),
        difficulty: z.number().int(),
      }),
    ),
  }),
);
export type FactExaminerOutput = z.infer<typeof FactExaminerSchema>;

/** A judge that sees only the card and the claimed answer, never the writer's reasoning. */
export const EntailmentSchema = contract(
  z.object({
    judgments: z.array(z.object({ number: z.number().int(), verdict: z.enum(["entailed", "contradicted", "not_stated"]), quote: z.string() })),
  }),
);
export type EntailmentOutput = z.infer<typeof EntailmentSchema>;

export const SolverSchema = contract(z.object({ answers: z.array(z.object({ number: z.number().int(), answer: z.string() })) }));
export type SolverOutput = z.infer<typeof SolverSchema>;

// Study notes (N-001). Flat like the generation schemas: empty strings and arrays mean "none".
// The worked example is verified in code afterwards (bank reuse, code run, or Solver agreement).
export const NotesSchema = contract(
  z.object({
    tldr: z.string(),
    key_ideas: z.array(z.string()),
    worked_example_prompt: z.string(),
    worked_example_answer: z.string(),
    worked_example_steps: z.array(z.string()),
    /** Id of the example-pool question reused, or empty for a fresh example. */
    source_question_id: z.string(),
    pitfalls: z.array(z.object({ misconception_id: z.string(), text: z.string() })),
    try_next: z.string(),
    visual: TeacherVisualSchema,
  }),
);
export type NotesOutput = z.infer<typeof NotesSchema>;

/** Most section writers one note uses (A-010). The outline may not ask for more, so a plan never outgrows the writers. */
export const MAX_NOTE_WRITERS = 3;

/**
 * The note planner's outline (A-010): what each section covers and the terms and notation every writer must keep to.
 * Flat, like the other schemas: empty arrays mean "none".
 */
export const NotesOutlineSchema = contract(
  z.object({
    sections: z.array(
      z.object({
        heading: z.string().min(1),
        /** The one idea this section explains, so two writers never cover the same ground. */
        covers: z.string().min(1),
        terms: z.array(z.string()),
        notation: z.array(z.string()),
      }),
    ).min(1).max(MAX_NOTE_WRITERS),
  }),
);
export type NotesOutline = z.infer<typeof NotesOutlineSchema>["result"];

/** One section writer's draft: prose and key ideas for its slice. The editor turns the drafts into the note. */
export const NoteSectionSchema = contract(
  z.object({
    explanation: z.string().min(1),
    key_ideas: z.array(z.string()),
  }),
);
export type NoteSection = z.infer<typeof NoteSectionSchema>["result"];

export const ROLES = {
  teach: "teacher.explain",
  // Its own role because the output shape differs: the role names the structured-output schema.
  teachWorked: "teacher.explain_worked",
  reteach: "teacher.reteach",
  hint: "teacher.hint",
  notes: "teacher.notes",
  evaluator: "evaluator",
  errorAnalyzer: "error_analyzer",
  planner: "planner",
  examiner: "examiner",
  templateAuthor: "template_author",
  factExaminer: "fact_examiner",
  entailment: "entailment_judge",
  solver: "solver",
  tutor: "tutor.socratic",
} as const;

/** Evaluator confidence below this escalates once, then yields insufficient_evidence. */
export const EVALUATOR_MIN_CONFIDENCE = 0.6;
