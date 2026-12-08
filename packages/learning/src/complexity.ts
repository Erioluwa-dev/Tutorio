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

/** The most of a plan's tasks that may keep `hard`: the planner tends to over-label, and `hard` runs on the dearest tier. */
export const HARD_PERCENT = 30;

/**
 * Keeps `hard` on at most `ceil(30% of all tasks)`, the first ones in plan order; later hard labels become `normal`.
 * Pure: it returns new tasks and leaves the input alone. Other labels, and tasks with none, are untouched.
 */
export function capHardLabels<T extends { complexity?: Complexity | undefined }>(tasks: readonly T[]): T[] {
  let room = Math.ceil((tasks.length * HARD_PERCENT) / 100);
  return tasks.map((t) => {
    if (t.complexity !== "hard") return t;
    if (room > 0) {
      room -= 1;
      return t;
    }
    return { ...t, complexity: "normal" };
  });
}
