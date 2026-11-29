import { z } from "zod";

/** The 03 contract around a flat result (empty strings and arrays mean "none"; no nullable fields). */
function contract<R extends z.ZodType>(result: R) {
  return z.object({
    result,
    evidence: z.array(z.string()),
    confidence: z.number().min(0).max(1),
    identified_uncertainties: z.array(z.string()),
    recommended_next_action: z.enum(["teach", "practice", "prerequisite_check", "advance", "complete"]).nullable(),
  });
}

export const PAPER_EXTRACT_ROLE = "past_paper.extract";
export const PAST_EXPLAIN_ROLE = "past.explain";

/**
 * One window of a past paper or assignment. Everything is a string so an absent value is "" and code does the
 * parsing: `year`, `marks` are digits or "", `semester` is `first`, `second` or "", `item_type` is one of the six
 * types, `concept_labels` are the `c1`..`cN` labels from the prompt.
 */
export const PaperExtractionSchema = contract(
  z.object({
    paper: z.object({ year: z.string(), session: z.string(), semester: z.string(), label: z.string() }),
    stems: z.array(z.object({ key: z.string(), text: z.string() })),
    items: z.array(
      z.object({
        number: z.string(),
        parent: z.string(),
        stem_key: z.string(),
        prompt: z.string(),
        item_type: z.string(),
        marks: z.string(),
        options: z.array(z.object({ id: z.string(), text: z.string() })),
        code: z.string(),
        code_language: z.string(),
        diagram_note: z.string(),
        concept_labels: z.array(z.string()),
        printed_answer: z.string(),
      }),
    ),
  }),
);
export type PaperExtractionOutput = z.infer<typeof PaperExtractionSchema>;

/** The Teacher's explanation of one past question after the student has answered it. */
export const PastExplainSchema = contract(z.object({ explanation: z.string().min(1) }));
export type PastExplainOutput = z.infer<typeof PastExplainSchema>;
