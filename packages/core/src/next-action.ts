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
