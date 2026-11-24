import { z } from "zod";

/**
 * Runtime roles and output schemas of background key resolution (E-007). Every reply uses the 03 contract with a
 * flat result: empty strings and arrays mean "none" and no result field is nullable. Code validates every value
 * before it becomes evidence; a model never decides a key status.
 */

function contract<R extends z.ZodType>(result: R) {
  return z.object({
    result,
    evidence: z.array(z.string()),
    confidence: z.number().min(0).max(1),
    identified_uncertainties: z.array(z.string()),
    recommended_next_action: z.enum(["teach", "practice", "prerequisite_check", "advance", "complete"]).nullable(),
  });
}

export const KEY_ROLES = {
  solve: "key.solve",
  formalizer: "key.formalizer",
  markingPoints: "key.marking_points",
  reviewer: "key_reviewer",
  markSchemeExtract: "markscheme.extract",
} as const;

/** An independent solve. MCQ answers are option ids. `unsure` when the question has no single defensible answer. */
export const KeySolveSchema = contract(z.object({ answer: z.string(), unsure: z.boolean(), working: z.string() }));
export type KeySolveOutput = z.infer<typeof KeySolveSchema>;

/** A SymPy program that prints only the final answer (D-16a). It is run in the sandbox, never trusted as text. */
export const KeyFormalizerSchema = contract(z.object({ program: z.string(), unsure: z.boolean() }));
export type KeyFormalizerOutput = z.infer<typeof KeyFormalizerSchema>;

/** Marking points for an open item; code checks their number, marks and threshold (`validateMarkingPoints`). */
export const KeyMarkingPointsSchema = contract(
  z.object({ points: z.array(z.object({ description: z.string(), marks: z.number() })), partial_min: z.number() }),
);
export type KeyMarkingPointsOutput = z.infer<typeof KeyMarkingPointsSchema>;

/** The AI key reviewer: one source that never verifies alone (enforced by the E-006 rules). */
export const KeyReviewSchema = contract(z.object({ verdict: z.enum(["approve", "reject", "unsure"]), reason: z.string() }));
export type KeyReviewOutput = z.infer<typeof KeyReviewSchema>;

/** One entry per item the mark scheme answers; `answer` empty when it gives marking points instead. */
export const MarkSchemeExtractSchema = contract(
  z.object({
    items: z.array(
      z.object({
        number: z.string(),
        answer: z.string(),
        marking_points: z.array(z.object({ description: z.string(), marks: z.number() })),
      }),
    ),
  }),
);
export type MarkSchemeExtractOutput = z.infer<typeof MarkSchemeExtractSchema>;
