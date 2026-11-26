import type { Curriculum } from "./curriculum";
import type { MasteryState } from "./mastery";

export type NextActionKind = "teach" | "practice" | "prerequisite_check" | "advance" | "review" | "complete";

export interface NextAction {
  action: NextActionKind;
  concept_id: string;
  reason: string;
  module_id?: string;
}

export interface NextActionInput {
  curriculum: Curriculum;
  targetConceptId: string;
  /** Missing entries are treated as UNKNOWN. */
  mastery: Readonly<Record<string, MasteryState | undefined>>;
  /** Concepts whose scheduled review is due; reviews come before new material. */
  dueForReview?: readonly string[];
  externalPrerequisites?: Readonly<Record<string, readonly { conceptId: string; moduleId: string }[]>>;
  /** When supplied, ready concepts are ranked by study priority; equal priorities retain curriculum order. */
  priorities?: Readonly<Record<string, number>>;
}

const stateOf = (m: NextActionInput["mastery"], id: string): MasteryState => m[id] ?? "UNKNOWN";
const WEAK: readonly MasteryState[] = ["UNKNOWN", "INTRODUCED", "REGRESSED"];
const AT_LEAST_DEVELOPING: readonly MasteryState[] = ["DEVELOPING", "PROFICIENT", "MASTERED"];

export const isWeakPrerequisite = (state: MasteryState | undefined): boolean => WEAK.includes(state ?? "UNKNOWN");

export function recommendNextAction(input: NextActionInput): NextAction {
  const { curriculum, targetConceptId, mastery } = input;
  const index = curriculum.concepts.findIndex((c) => c.id === targetConceptId);
  const target = curriculum.concepts[index];
  if (!target) throw new Error(`unknown concept ${targetConceptId}`);

  for (const prereqId of target.prerequisite_concept_ids) {
    const s = stateOf(mastery, prereqId);
    if (isWeakPrerequisite(s)) {
      return { action: "prerequisite_check", concept_id: prereqId, reason: `prerequisite ${prereqId} is ${s}` };
    }
  }

  for (const prerequisite of input.externalPrerequisites?.[targetConceptId] ?? []) {
    const s = stateOf(mastery, prerequisite.conceptId);
    if (isWeakPrerequisite(s)) {
      return {
        action: "prerequisite_check",
        concept_id: prerequisite.conceptId,
        module_id: prerequisite.moduleId,
        reason: `prerequisite ${prerequisite.conceptId} is ${s}`,
      };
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

  const isReady = (c: Curriculum["concepts"][number]): boolean => {
    const s = stateOf(mastery, c.id);
    return (
      s !== "PROFICIENT" &&
      s !== "MASTERED" &&
      c.prerequisite_concept_ids.every((p) => AT_LEAST_DEVELOPING.includes(stateOf(mastery, p)))
    );
  };
  const next = input.priorities === undefined
    ? curriculum.concepts.slice(index + 1).find(isReady)
    : curriculum.concepts
        .map((concept, order) => ({ concept, order }))
        .filter(({ concept }) => isReady(concept))
        .sort((a, b) => (input.priorities?.[b.concept.id] ?? 0) - (input.priorities?.[a.concept.id] ?? 0) || a.order - b.order)[0]?.concept;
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
      return state === "MASTERED"
        ? `${name} was mastered a while ago; a short check shows it has stuck.`
        : state === "PROFICIENT"
          ? `${name} was proficient a while ago; a short check shows it has stuck.`
          : `${name} is due for a short check to see that it has stuck.`;
    case "advance": {
      const index = curriculum.concepts.findIndex((c) => c.id === rec.concept_id);
      const before = curriculum.concepts.slice(0, Math.max(index, 0)).reverse().find((c) => ["PROFICIENT", "MASTERED"].includes(mastery[c.id] ?? "UNKNOWN"));
      return before === undefined ? `You are ready for ${name}.` : `${before.name} is proficient, so ${name} is ready.`;
    }
    case "complete": {
      // `complete` only means the target is done and nothing later is ready; judge the whole course from real mastery.
      const done = (id: string): boolean => ["PROFICIENT", "MASTERED"].includes(mastery[id] ?? "UNKNOWN");
      const open = curriculum.concepts.filter((c) => !done(c.id));
      if (open.length === 0) return "Every concept in this course is proficient or mastered for now.";
      const unmet = (c: Curriculum["concepts"][number]): string | undefined =>
        c.prerequisite_concept_ids.find((p) => !AT_LEAST_DEVELOPING.includes(mastery[p] ?? "UNKNOWN"));
      const blocked = open.find((c) => unmet(c) !== undefined);
      if (blocked !== undefined) return `Nothing new is ready yet: ${blocked.name} needs ${nameIn(curriculum, unmet(blocked) ?? "")} first.`;
      const left = open[0];
      return `Nothing new is ready yet: ${left?.name ?? "part of the course"} is the weakest part of the course and is worth strengthening.`;
    }
  }
}
