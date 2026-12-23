import type { KeyStatus, Question } from "@tutorio/core";
import type { QuestionCheck } from "./types";

/** The plain-language lines a "How we checked this" sheet lists (P-002). None of them names or hints at the answer. */
export const CHECK_TEXT = {
  structural: "Passed our structural rules: one clear question, a well-formed answer format and valid options",
  computed: "The answer was recomputed, or the program run in the sandbox",
  model_agreed: "An independent solve agreed with the answer",
  grounded: "The answer matched the course material",
  mark_scheme: "Marked against a written mark scheme",
  authored: "Written by the course author",
} as const;

function hasKey(q: Question): boolean {
  return q.expected_answer !== undefined || q.rubric !== undefined;
}

/**
 * The answer status and the checks a question passed, safe to show before grading: it reads only how the key was
 * checked, never the key itself. A recorded D-10 key status (E-006) wins; otherwise the verification tier decides.
 * Authored questions carry no tier and are trusted as written, matching how mastery already counts them.
 */
export function questionCheck(q: Question): QuestionCheck {
  const checks: string[] = [];
  if (q.source === "generated") checks.push(CHECK_TEXT.structural);
  if (q.source === "authored") checks.push(CHECK_TEXT.authored);
  const tier = q.verification_tier;
  if (tier === "computed" || tier === "model_agreed" || tier === "grounded") checks.push(CHECK_TEXT[tier]);
  if (q.rubric !== undefined) checks.push(CHECK_TEXT.mark_scheme);

  let status: KeyStatus;
  if (q.key_status !== undefined && q.key_status !== null) status = q.key_status;
  else if (!hasKey(q)) status = "unkeyed";
  else if (tier === "computed" || tier === "model_agreed" || tier === "grounded") status = "verified";
  else if (tier === undefined && q.source === "authored") status = "verified";
  else status = "proposed";
  return { status, checks };
}
