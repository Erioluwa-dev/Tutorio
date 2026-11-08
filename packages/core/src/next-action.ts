import type { Curriculum } from "./curriculum";
import type { MasteryState } from "./mastery";

export type NextActionKind = "teach" | "practice" | "prerequisite_check" | "advance" | "review" | "complete";

export interface NextAction {
  action: NextActionKind;
  concept_id: string;
  reason: string;
}

export interface NextActionInput {
  curriculum: Curriculum;
  targetConceptId: string;
  /** Missing entries are treated as UNKNOWN. */
  mastery: Readonly<Record<string, MasteryState | undefined>>;
  /** Concepts whose scheduled review is due; reviews come before new material. */
  dueForReview?: readonly string[];
}

const stateOf = (m: NextActionInput["mastery"], id: string): MasteryState => m[id] ?? "UNKNOWN";
const WEAK: readonly MasteryState[] = ["UNKNOWN", "INTRODUCED", "REGRESSED"];
const AT_LEAST_DEVELOPING: readonly MasteryState[] = ["DEVELOPING", "PROFICIENT", "MASTERED"];

export function recommendNextAction(input: NextActionInput): NextAction {
  const { curriculum, targetConceptId, mastery } = input;
  const index = curriculum.concepts.findIndex((c) => c.id === targetConceptId);
  const target = curriculum.concepts[index];
  if (!target) throw new Error(`unknown concept ${targetConceptId}`);

  for (const prereqId of target.prerequisite_concept_ids) {
    const s = stateOf(mastery, prereqId);
    if (WEAK.includes(s)) {
      return { action: "prerequisite_check", concept_id: prereqId, reason: `prerequisite ${prereqId} is ${s}` };
    }
  }

  const state = stateOf(mastery, targetConceptId);
  if (state === "UNKNOWN" || state === "INTRODUCED") {
    return { action: "teach", concept_id: targetConceptId, reason: `${targetConceptId} is ${state}` };
  }
  if (state === "DEVELOPING" || state === "REGRESSED") {
    return { action: "practice", concept_id: targetConceptId, reason: `${targetConceptId} is ${state}` };
  }

  const due = input.dueForReview ?? [];
  const review = due.includes(targetConceptId) ? targetConceptId : curriculum.concepts.find((c) => due.includes(c.id))?.id;
  if (review !== undefined) {
    return { action: "review", concept_id: review, reason: `${review} is due for review` };
  }

  const next = curriculum.concepts.slice(index + 1).find((c) => {
    const s = stateOf(mastery, c.id);
    return (
      s !== "PROFICIENT" &&
      s !== "MASTERED" &&
      c.prerequisite_concept_ids.every((p) => AT_LEAST_DEVELOPING.includes(stateOf(mastery, p)))
    );
  });
  if (next) {
    return { action: "advance", concept_id: next.id, reason: `${targetConceptId} is ${state}; ${next.id} is ready` };
  }
  return { action: "complete", concept_id: targetConceptId, reason: `${targetConceptId} is ${state}; no further concepts ready` };
}

/** The policy's own reasons look like "call-stack is UNKNOWN" (ids and states). Prose reasons never start that way. */
const POLICY_REASON = /^(prerequisite )?[a-z0-9_-]+ is /;

const nameIn = (curriculum: Curriculum, id: string): string => curriculum.concepts.find((c) => c.id === id)?.name ?? id;

/**
 * The recommendation's reason in plain words for a screen. Reasons that are already prose (the bank-exhausted
 * messages) pass through unchanged. Display only: the action itself is still decided by `recommendNextAction`.
 */
export function explainNextAction(
  curriculum: Curriculum,
  rec: NextAction,
  mastery: Readonly<Record<string, MasteryState | undefined>>,
): string {
  if (!POLICY_REASON.test(rec.reason)) return rec.reason;
  const name = nameIn(curriculum, rec.concept_id);
  const state = mastery[rec.concept_id] ?? "UNKNOWN";
  switch (rec.action) {
    case "teach":
      return state === "INTRODUCED" ? `You have met ${name} but not shown it yet, so a short lesson comes first.` : `${name} is new to you, so a short lesson comes first.`;
    case "practice":
      return state === "REGRESSED" ? `${name} has slipped since you last practiced it, so more practice will rebuild it.` : `${name} is still developing; more practice will firm it up.`;
    case "prerequisite_check":
      return `${name} comes before what you are working on and is still shaky, so we check it first.`;
    case "review":
      return `${name} was proficient a while ago; a short check shows it has stuck.`;
    case "advance": {
      const index = curriculum.concepts.findIndex((c) => c.id === rec.concept_id);
      const before = curriculum.concepts.slice(0, Math.max(index, 0)).reverse().find((c) => ["PROFICIENT", "MASTERED"].includes(mastery[c.id] ?? "UNKNOWN"));
      return before === undefined ? `You are ready for ${name}.` : `${before.name} is proficient, so ${name} is ready.`;
    }
    case "complete":
      return "Every concept in this course is proficient or mastered for now.";
  }
}
