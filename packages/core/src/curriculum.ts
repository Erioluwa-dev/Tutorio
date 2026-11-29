import { z } from "zod";
import { KeyClassSchema, KeyStatusSchema } from "./key-status";
import { RubricSchema, rubricProblems } from "./rubric";

export const AnswerTypeSchema = z.enum(["multiple_choice", "exact_value", "free_text", "code"]);
/** `code`: the student writes a program (in the question's `language`); its printed output is compared with `expected_answer`. */
export type AnswerType = z.infer<typeof AnswerTypeSchema>;

/** Languages the sandbox can run. Python is the default wherever a language is not stated. */
export const CodeLanguageSchema = z.enum(["python", "c", "sql", "javascript"]);
export type CodeLanguage = z.infer<typeof CodeLanguageSchema>;
export const DEFAULT_CODE_LANGUAGE: CodeLanguage = "python";

/** Caps on what a question may feed its program: stdin, and the virtual files visible to `fopen`. */
export const CODE_INPUT_MAX_CHARS = 2_000;
export const CODE_FILES_MAX_COUNT = 5;
export const CODE_FILES_MAX_TOTAL_CHARS = 8_000;
const CODE_FILE_NAME = /^[A-Za-z0-9_][A-Za-z0-9_.-]{0,63}$/;

/** Virtual files for a code question: flat names only (no directories), bounded count and size. */
export const CodeFilesSchema = z
  .record(z.string().regex(CODE_FILE_NAME), z.string())
  .refine((f) => Object.keys(f).length <= CODE_FILES_MAX_COUNT, { message: "too many files" })
  .refine((f) => Object.values(f).reduce((n, c) => n + c.length, 0) <= CODE_FILES_MAX_TOTAL_CHARS, { message: "files too large" });
export type CodeFiles = z.infer<typeof CodeFilesSchema>;

export const ConceptSchema = z.object({
  id: z.string().min(1),
  curriculum_id: z.string().min(1),
  name: z.string().min(1),
  description: z.string(),
  prerequisite_concept_ids: z.array(z.string()),
  difficulty: z.number().int().min(1).max(5),
});
export type Concept = z.infer<typeof ConceptSchema>;

export const QuestionOptionSchema = z.object({ id: z.string().min(1), text: z.string() });

/** How a question's key was verified. Only the first three feed mastery; `unverified` never does. */
export const VerificationTierSchema = z.enum(["computed", "grounded", "model_agreed", "unverified"]);
export type VerificationTier = z.infer<typeof VerificationTierSchema>;

export const AnswerFormSchema = z.enum(["any", "simplified", "expanded", "factored", "exact", "decimal"]);
export type AnswerForm = z.infer<typeof AnswerFormSchema>;

/** Per-question grading options for code-compared answers (units, tolerance, formulae). */
export const CompareRuleSchema = z.object({
  /** Relative tolerance for numeric comparison. Default 1e-9; physics templates use ~0.01. */
  relTol: z.number().nonnegative().optional(),
  /** Absolute tolerance floor (needed near zero). Default 1e-9. */
  absTol: z.number().nonnegative().optional(),
  /** When true, a trailing unit is parsed and must match via alias (e.g. "m/s" == "ms-1"). */
  allowUnits: z.boolean().optional(),
  /** When true, chemical-formula normalization applies (subscripts, spacing; case-insensitive). */
  formula: z.boolean().optional(),
  /** Significant figures the template asked for. Only enforced with `form: "decimal"`; otherwise grading stays tolerance-based. */
  sigfigs: z.number().int().min(1).optional(),
  /** Other valid answer keys (T-010). Each is compared like `expected_answer`. */
  accepted_answers: z.array(z.string().min(1).max(200)).max(10).optional(),
  /** The form the answer must be written in (T-010). Default `any`. A right value in another form is partially correct. */
  form: AnswerFormSchema.optional(),
  /** Decimal places for `form: "decimal"`. */
  dp: z.number().int().min(0).max(15).optional(),
});
export type CompareRule = z.infer<typeof CompareRuleSchema>;

export const QuestionSchema = z.object({
  id: z.string().min(1),
  concept_ids: z.array(z.string()).min(1),
  variant_group: z.string().min(1),
  difficulty: z.number().int().min(1).max(5),
  answer_type: AnswerTypeSchema,
  prompt: z.string().min(1),
  options: z.array(QuestionOptionSchema).optional(),
  expected_answer: z.string().optional(),
  rubric: RubricSchema.optional(),
  authored_hints: z.array(z.string()).max(3).optional(),
  is_transfer: z.boolean(),
  /** `past_paper` and `assignment` items (D-14) live in a module curriculum but are never part of the shared copy. */
  source: z.enum(["authored", "generated", "past_paper", "assignment"]),
  verification_tier: VerificationTierSchema.optional(),
  grading: CompareRuleSchema.optional(),
  template_id: z.string().min(1).optional(),
  params: z.record(z.string(), z.unknown()).optional(),
  /** For `code` answers: the language the student's program is written and run in. Absent means Python. */
  language: CodeLanguageSchema.optional(),
  /** Module-level audience tag. Missing tags remain visible for legacy and single-language content. */
  language_tag: z.enum(["python", "c", "neutral"]).optional(),
  /** For `code` answers: text fed to the program's standard input (scanf). */
  code_input: z.string().max(CODE_INPUT_MAX_CHARS).optional(),
  /** For `code` answers: files visible to the program in its in-memory file system (fopen). */
  code_files: CodeFilesSchema.optional(),
  /** D-10 key status (E-006). Absent or null: not under D-10, governed by `verification_tier` as before. */
  key_status: KeyStatusSchema.nullable().optional(),
  /** Which verification rules apply; set for past and assignment items only. */
  key_class: KeyClassSchema.optional(),
});
export type Question = z.infer<typeof QuestionSchema>;

export const MisconceptionTypeSchema = z.object({
  id: z.string().min(1),
  concept_id: z.string().min(1),
  description: z.string(),
  indicators: z.array(z.string()),
});
export type MisconceptionType = z.infer<typeof MisconceptionTypeSchema>;

/** How a generated course was requested, so more questions can be written for it later in the same context. */
export const GenerationContextSchema = z.object({
  domain: z.enum(["programming", "math", "physics", "chemistry", "communication", "computing", "social_studies"]),
  topic: z.string().min(1),
  goal: z.string().min(1),
  level: z.string().min(1),
});
export type GenerationContext = z.infer<typeof GenerationContextSchema>;

export const CurriculumSchema = z.object({
  id: z.string().min(1),
  slug: z.string().min(1),
  title: z.string().min(1),
  version: z.string().min(1),
  status: z.string().min(1),
  generation: GenerationContextSchema.optional(),
  // Array order is the curriculum order used for "next concept" decisions.
  concepts: z.array(ConceptSchema),
  questions: z.array(QuestionSchema),
  misconceptions: z.array(MisconceptionTypeSchema),
});
export type Curriculum = z.infer<typeof CurriculumSchema>;

export type CurriculumErrorCode =
  | "unknown_prerequisite"
  | "prerequisite_cycle"
  | "too_few_variant_groups"
  | "no_transfer_question"
  | "mc_answer_not_in_options"
  | "missing_expected_answer"
  | "missing_rubric"
  | "invalid_rubric"
  | "unknown_concept_in_misconception"
  | "unknown_concept_in_question";

export interface CurriculumError {
  code: CurriculumErrorCode;
  message: string;
}

export function validateCurriculum(c: Curriculum): CurriculumError[] {
  const errors: CurriculumError[] = [];
  const add = (code: CurriculumErrorCode, message: string): void => {
    errors.push({ code, message });
  };
  const conceptIds = new Set(c.concepts.map((x) => x.id));

  for (const concept of c.concepts) {
    for (const p of concept.prerequisite_concept_ids) {
      if (!conceptIds.has(p)) add("unknown_prerequisite", `${concept.id} has unknown prerequisite ${p}`);
    }
  }

  const prereqs = new Map(c.concepts.map((x) => [x.id, x.prerequisite_concept_ids]));
  const done = new Set<string>();
  const onPath = new Set<string>();
  const visit = (id: string): void => {
    if (onPath.has(id)) {
      add("prerequisite_cycle", `prerequisite cycle involving ${id}`);
      return;
    }
    if (done.has(id)) return;
    onPath.add(id);
    for (const p of prereqs.get(id) ?? []) {
      if (conceptIds.has(p)) visit(p);
    }
    onPath.delete(id);
    done.add(id);
  };
  for (const id of conceptIds) visit(id);

  for (const concept of c.concepts) {
    const qs = c.questions.filter((q) => q.concept_ids.includes(concept.id));
    if (new Set(qs.map((q) => q.variant_group)).size < 2) {
      add("too_few_variant_groups", `${concept.id} has fewer than 2 variant groups`);
    }
    if (!qs.some((q) => q.is_transfer)) add("no_transfer_question", `${concept.id} has no transfer question`);
  }

  for (const q of c.questions) {
    for (const id of q.concept_ids) {
      if (!conceptIds.has(id)) add("unknown_concept_in_question", `${q.id} references unknown concept ${id}`);
    }
    if (q.answer_type === "free_text") {
      if (q.rubric === undefined) {
        add("missing_rubric", `${q.id} is free_text without rubric`);
        continue;
      }
      for (const p of rubricProblems(q.rubric)) add("invalid_rubric", `${q.id}: ${p}`);
      const catalog = new Set(c.misconceptions.filter((m) => q.concept_ids.includes(m.concept_id)).map((m) => m.id));
      for (const m of q.rubric.common_mistakes) {
        if (m.misconception_id !== undefined && !catalog.has(m.misconception_id)) {
          add("invalid_rubric", `${q.id}: mistake ${m.id} links ${m.misconception_id}, which is not in its concept's catalog`);
        }
      }
      continue;
    }
    if (q.expected_answer === undefined || q.expected_answer.trim() === "") {
      add("missing_expected_answer", `${q.id} has no expected_answer`);
    } else if (q.answer_type === "multiple_choice") {
      const expected = q.expected_answer;
      if (!(q.options ?? []).some((o) => o.id === expected)) {
        add("mc_answer_not_in_options", `${q.id} expected_answer is not among options`);
      }
    }
  }

  for (const m of c.misconceptions) {
    if (!conceptIds.has(m.concept_id)) {
      add("unknown_concept_in_misconception", `${m.id} references unknown concept ${m.concept_id}`);
    }
  }
  return errors;
}
