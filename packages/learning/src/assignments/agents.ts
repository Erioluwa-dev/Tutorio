import { z } from "zod";

function contract<R extends z.ZodType>(result: R) {
  return z.object({ result, evidence: z.array(z.string()), confidence: z.number().min(0).max(1), identified_uncertainties: z.array(z.string()), recommended_next_action: z.enum(["teach", "practice", "prerequisite_check", "advance", "complete"]).nullable() });
}

export const ASSIGNMENT_HINT_ROLE = "assignment.hint";
export const ASSIGNMENT_FEEDBACK_ROLE = "assignment.draft_feedback";
export const ASSIGNMENT_SOLUTION_ROLE = "assignment.worked_solution";
export const AssignmentHintSchema = contract(z.object({ hint: z.string().min(1) }));
export const AssignmentFeedbackSchema = contract(z.object({ strengths: z.array(z.string()), gaps: z.array(z.string()), next_step: z.string() }));
export const AssignmentSolutionSchema = contract(z.object({ steps: z.array(z.string()), final_answer: z.string() }));
export type AssignmentHint = z.infer<typeof AssignmentHintSchema>["result"];
export type AssignmentFeedback = z.infer<typeof AssignmentFeedbackSchema>["result"];
export type AssignmentSolution = z.infer<typeof AssignmentSolutionSchema>["result"];
