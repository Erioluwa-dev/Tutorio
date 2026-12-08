import type { LEARNING_GOALS, LEVELS } from "@tutorio/core";

// Client-safe: "use client" components import this file, so it must never import server-only code
// (@tutorio/learning, @tutorio/db, @tutorio/ai, node:*). A guard test enforces it.

/**
 * Why starting a course failed, in the terms the start-course screen designs for (U-001). Built on the server from
 * a service error code, so no provider or planner text ever reaches the screen.
 */
export interface CourseFailure {
  kind: "refused" | "limited" | "failed" | "generic";
  message: string;
  /** `refused`: supported topics closest to what was typed. */
  suggestions?: string[];
  /** `limited`: ISO time when another attempt becomes possible. */
  resetsAt?: string;
}

export interface FormState {
  error: string | null;
  /** Set only by the start-course form. */
  failure?: CourseFailure | null;
  /** Start-course: the job building a new topic's course, whose steps the page follows. */
  jobId?: string | null;
  /** Start-course: the job ended and the page asked how it went (so its steps are no longer shown as running). */
  finished?: boolean;
}

export const initialFormState: FormState = { error: null };

export const GOAL_LABELS: Record<(typeof LEARNING_GOALS)[number], string> = {
  exam: "Preparing for an exam",
  class: "Keeping up with a class",
  work: "For work or a project",
  curiosity: "Just curious",
};

export const LEVEL_LABELS: Record<(typeof LEVELS)[number], string> = {
  beginner: "Beginner",
  intermediate: "Intermediate",
  advanced: "Advanced",
};
