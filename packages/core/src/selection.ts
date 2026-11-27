import type { Curriculum, Question } from "./curriculum";
import { keyCountsForMastery } from "./key-status";

export type SelectionPurpose = "diagnostic" | "practice" | "retry" | "transfer";

export interface SelectQuestionInput {
  curriculum: Curriculum;
  conceptId: string;
  purpose: SelectionPurpose;
  seenQuestionIds: readonly string[];
  seenVariantGroups: readonly string[];
  /** Never served: questions drawn from these templates (retired templates) and questions with these ids (retired questions). */
  excludedTemplateIds?: readonly string[];
  /**
   * Authored difficulty (1-5) to aim for, from the learner model. Practice and retry pick the unseen question closest
   * to it (easier first on ties). Omitted: easiest first, as before. Diagnostics and transfer ignore it, since
   * transfer items are scarce and decide PROFICIENT.
   */
  targetDifficulty?: number | undefined;
  /** Language-aware module selection; untagged legacy items remain eligible. */
  language?: "python" | "c" | undefined;
}

const DIAGNOSTIC_MIN = 3;
const DIAGNOSTIC_MAX = 8;
const DIAGNOSTIC_PER_CONCEPT = 2;

function byDifficultyThenId(a: Question, b: Question): number {
  return a.difficulty - b.difficulty || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
}

/**
 * The adaptive loop serves only questions whose key counts for mastery (E-006): a disputed question, or a past item
 * that is not verified, is never selected. Questions with no key status (authored, generated) are unaffected.
 */
export function keyServable(q: Question): boolean {
  return keyCountsForMastery(q.key_status ?? null, q.key_class ?? null);
}

/** The curriculum with only `keyServable` questions, for selectors that take a whole curriculum. */
export function servableCurriculum(curriculum: Curriculum): Curriculum {
  return curriculum.questions.every(keyServable) ? curriculum : { ...curriculum, questions: curriculum.questions.filter(keyServable) };
}

function forConcept(curriculum: Curriculum, conceptId: string): Question[] {
  return curriculum.questions.filter((q) => q.concept_ids.includes(conceptId) && keyServable(q)).sort(byDifficultyThenId);
}

function usable(q: Question, excluded: readonly string[] | undefined): boolean {
  return excluded === undefined || (!excluded.includes(q.id) && (q.template_id === undefined || !excluded.includes(q.template_id)));
}

export function selectQuestion(input: SelectQuestionInput): Question | null {
  const unseen = forConcept(input.curriculum, input.conceptId).filter((q) => input.language === undefined || q.language_tag === undefined || q.language_tag === "neutral" || q.language_tag === input.language).filter(
    (q) => !input.seenQuestionIds.includes(q.id) && usable(q, input.excludedTemplateIds),
  );
  const freshGroup = (q: Question): boolean => !input.seenVariantGroups.includes(q.variant_group);
  if (input.purpose === "diagnostic") return unseen[0] ?? null;
  const target = input.targetDifficulty;
  // Stable sort keeps easier-then-id order among questions equally far from the target.
  const ranked = target === undefined ? unseen : unseen.toSorted((a, b) => Math.abs(a.difficulty - target) - Math.abs(b.difficulty - target));
  switch (input.purpose) {
    case "practice":
      return ranked[0] ?? null;
    case "retry":
      return ranked.find(freshGroup) ?? null;
    case "transfer":
      return unseen.find((q) => q.is_transfer && freshGroup(q)) ?? null;
  }
}

/**
 * Questions for the target concept first, then its direct prerequisites, one per variant group. Transfer items
 * are never used: they are kept for the transfer step, and since PROFICIENT needs a transfer solve, a diagnostic
 * can raise a concept at most to DEVELOPING. It steers the session but cannot award proficiency, which limits
 * the damage of an undetected wrong key in a generated course (G-007).
 */
export function selectDiagnostic(input: {
  curriculum: Curriculum;
  conceptId: string;
  seenQuestionIds?: readonly string[];
  excludedTemplateIds?: readonly string[];
  language?: "python" | "c" | undefined;
}): Question[] {
  const { curriculum, conceptId } = input;
  const seen = input.seenQuestionIds ?? [];
  const target = curriculum.concepts.find((c) => c.id === conceptId);
  if (!target) return [];
  const ids = [conceptId, ...curriculum.concepts.filter((c) => target.prerequisite_concept_ids.includes(c.id)).map((c) => c.id)];

  const queues = ids.map((id) => {
    const groups = new Set<string>();
    return forConcept(curriculum, id).filter((q) => {
      if (input.language !== undefined && q.language_tag !== undefined && q.language_tag !== "neutral" && q.language_tag !== input.language) return false;
      if (q.is_transfer || seen.includes(q.id) || groups.has(q.variant_group) || !usable(q, input.excludedTemplateIds)) return false;
      groups.add(q.variant_group);
      return true;
    });
  });

  const picked: Question[] = [];
  const take = (q: Question | undefined): void => {
    if (q && picked.length < DIAGNOSTIC_MAX && !picked.some((p) => p.id === q.id)) picked.push(q);
  };
  for (let round = 0; round < DIAGNOSTIC_PER_CONCEPT; round++) {
    for (const queue of queues) take(queue[round]);
  }
  // Top up from the target (then prerequisites) only if the capped pass fell short.
  for (let round = DIAGNOSTIC_PER_CONCEPT; picked.length < DIAGNOSTIC_MIN && round < 64; round++) {
    for (const queue of queues) {
      if (picked.length < DIAGNOSTIC_MIN) take(queue[round]);
    }
  }
  return picked;
}
