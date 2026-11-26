import { z } from "zod";

/** The 03 contract around a flat result (empty strings and arrays mean "none"; no nullable fields). */
export function contract<R extends z.ZodType>(result: R) {
  return z.object({
    result,
    evidence: z.array(z.string()),
    confidence: z.number().min(0).max(1),
    identified_uncertainties: z.array(z.string()),
    recommended_next_action: z.enum(["teach", "practice", "prerequisite_check", "advance", "complete"]).nullable(),
  });
}

export const MODULE_PLANNER_ROLE = "module.planner";

/**
 * A module's concept map. `outline_topic` is the 1-based number of the outline topic the concept comes from, or 0 when
 * it comes from no listed topic. Code validates everything else (see `validateModulePlan`).
 */
export const ModulePlannerSchema = contract(
  z.object({
    /** Non-empty when the module cannot be turned into a course map. */
    refusal: z.string(),
    concepts: z.array(
      z.object({
        key: z.string(),
        name: z.string(),
        description: z.string(),
        outline_topic: z.number().int(),
        prerequisite_keys: z.array(z.string()),
        difficulty: z.number().int(),
        misconceptions: z.array(z.object({ key: z.string(), description: z.string() })),
      }),
    ),
  }),
);
export type ModulePlannerOutput = z.infer<typeof ModulePlannerSchema>;
