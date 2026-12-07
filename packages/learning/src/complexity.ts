import { z } from "zod";
import type { Tier } from "@tutorio/ai";
import type { PlannedConcept } from "@tutorio/core";

/** What the planner says about how hard a task is. It names a difficulty, never a tier or a model (D-39). */
export const COMPLEXITIES = ["light", "normal", "hard"] as const;
export type Complexity = (typeof COMPLEXITIES)[number];

/**
 * Model output is untrusted: a missing, misspelt or invented label (including a model or tier name) must not fail the
 * whole plan, so anything but the three labels reads as `normal`.
 */
export const ComplexitySchema = z.enum(COMPLEXITIES).catch("normal");

/** The one place a label becomes a tier. */
export function tierForComplexity(complexity: Complexity): Tier {
  switch (complexity) {
    case "light":
      return "fast";
    case "normal":
      return "standard";
    case "hard":
      return "reasoning";
  }
}

/** A planned concept with the planner's label. Concepts read back from storage have none, which reads as normal. */
export type PlannedTask = PlannedConcept & { complexity?: Complexity };
