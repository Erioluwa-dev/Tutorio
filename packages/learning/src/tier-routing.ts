import type { Tier } from "@tutorio/ai";
import { ROLES } from "./agents";
import { tierForComplexity, type Complexity } from "./complexity";

/** The editor pass that merges the section writers' notes (A-010). */
export const NOTES_EDITOR_ROLE = "notes.editor";

/** The note planner (A-010): its outline fixes the headings, terms and notation every section writer follows. */
export const NOTES_PLANNER_ROLE = "notes.planner";

/** Roles that start on `reasoning` whatever the label: they fix the plan every later call depends on. */
const PINNED_ROLES: ReadonlySet<string> = new Set([ROLES.planner, NOTES_PLANNER_ROLE, NOTES_EDITOR_ROLE]);

/** Roles that write content for a task, so the task's label decides their tier. Checking roles are never listed. */
const LABELLED_ROLES: ReadonlySet<string> = new Set([ROLES.examiner, ROLES.templateAuthor]);

/**
 * The tier a role should start on, or null when the label does not apply and the call site keeps its own tier.
 * Grading, solving and the verifier are null for every label: a cheaper label must never make checking looser.
 */
export function tierForRole(role: string, complexity: Complexity | undefined): Tier | null {
  if (PINNED_ROLES.has(role)) return "reasoning";
  if (LABELLED_ROLES.has(role)) return tierForComplexity(complexity ?? "normal");
  return null;
}
