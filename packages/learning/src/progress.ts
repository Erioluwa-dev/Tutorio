import {
  applyMasteryResult,
  getMasteryRecord,
  insertRecommendation,
  listDueReviewConceptIds,
  listExternalPrerequisites,
  listMasteryAttempts,
  listMasteryRecords,
  listUserAttempts,
  listRetiredQuestionIds,
  listRetiredTemplateIds,
  lockMasteryRecordsTx,
  moduleOfCourse,
  setNextReview,
  type Db,
  type StoredSession,
} from "@tutorio/db";
import {
  computeMastery,
  countsAsEvidence,
  isWeakPrerequisite,
  nextReviewAt,
  recommendNextAction,
  selectQuestion,
  selectReviewQuestion,
  servableCurriculum,
  studyPriority,
  type Curriculum,
  type MasteryAttempt,
  type MasteryResult,
  type MasteryState,
  type NextAction,
  type Question,
  type SelectionPurpose,
} from "@tutorio/core";
import type { Env } from "./env";
import { moduleBlueprint } from "./blueprint";

export type MasteryMap = Record<string, MasteryState>;

export async function masteryMap(db: Db, userId: string): Promise<MasteryMap> {
  const map: MasteryMap = {};
  for (const r of await listMasteryRecords(db, userId)) map[r.conceptId] = r.state;
  return map;
}

export interface MasteryComputation {
  result: MasteryResult;
  counted: number;
  nextReviewAt: string | null;
}

/**
 * `extra` lets the caller preview an attempt that is not stored yet. `taught` is also implied by any
 * recorded state above UNKNOWN, since teaching is what first moves a concept to INTRODUCED.
 */
export async function computeFor(
  db: Db,
  userId: string,
  conceptId: string,
  taught: boolean,
  extra: MasteryAttempt[] = [],
  capAtDeveloping = false,
): Promise<MasteryComputation> {
  const record = await getMasteryRecord(db, userId, conceptId);
  const current = record?.state ?? "UNKNOWN";
  const attempts = [...(await listMasteryAttempts(db, userId, conceptId)), ...extra];
  const result = computeMastery({
    concept_id: conceptId,
    current_state: current,
    taught: taught || current !== "UNKNOWN",
    attempts,
    ...(capAtDeveloping && { cap_at_developing: true }),
  });
  return {
    result,
    counted: attempts.filter(countsAsEvidence).length,
    nextReviewAt: nextReviewAt(result.state, attempts),
  };
}

/** `diagnostic`: a diagnostic answer only steers the plan, so the evaluation is capped at DEVELOPING (README rule). */
export async function applyFor(env: Env, db: Db, userId: string, conceptId: string, taught: boolean, diagnostic = false): Promise<MasteryResult> {
  await lockMasteryRecordsTx(db, userId, [conceptId]);
  const { result, counted, nextReviewAt: due } = await computeFor(db, userId, conceptId, taught, [], diagnostic);
  await applyMasteryResult(db, userId, conceptId, result, env.now(), counted);
  // Passing a review keeps the state at MASTERED (no event), so the schedule is written on every evaluation.
  await setNextReview(db, userId, conceptId, due === null ? null : new Date(due));
  return result;
}

/**
 * Concepts due for review that still have a question a review session can serve (a fresh variant group, never a
 * transfer item), so whatever is offered can always be served.
 */
export async function reviewableConcepts(
  db: Db,
  userId: string,
  now: Date,
  curriculum: Curriculum,
  seen: { ids: string[]; groups: string[] },
  excludedTemplateIds: ReadonlySet<string> = new Set(),
  language?: "python" | "c",
): Promise<string[]> {
  const inCourse = new Set(curriculum.concepts.map((c) => c.id));
  return (await listDueReviewConceptIds(db, userId, now)).filter(
    (id) => inCourse.has(id) && pickReviewQuestion(curriculum, id, seen, excludedTemplateIds, language) !== null,
  );
}

/** The question a review of this concept would ask (G-013). Never one whose key does not count (E-006). */
export function pickReviewQuestion(
  curriculum: Curriculum,
  conceptId: string,
  seen: { ids: string[]; groups: string[] },
  excludedTemplateIds: ReadonlySet<string> = new Set(),
  language?: "python" | "c",
): Question | null {
  return selectReviewQuestion({
    curriculum: servableCurriculum(curriculum),
    conceptId,
    seenQuestionIds: seen.ids,
    seenVariantGroups: seen.groups,
    excludedTemplateIds: [...excludedTemplateIds],
    ...(language === undefined ? {} : { language }),
  });
}

export function recommend(curriculum: Curriculum, targetConceptId: string, mastery: MasteryMap, dueForReview: readonly string[] = [], priorities?: Readonly<Record<string, number>>): NextAction {
  return recommendNextAction({ curriculum, targetConceptId, mastery, dueForReview, ...(priorities === undefined ? {} : { priorities }) });
}

export async function recommendWithModuleLinks(db: Db, userId: string, courseId: string, curriculum: Curriculum, targetConceptId: string, mastery: MasteryMap, priorities?: Readonly<Record<string, number>>): Promise<NextAction> {
  const links = await listExternalPrerequisites(db, userId, courseId, targetConceptId);
  return recommendNextAction({ curriculum, targetConceptId, mastery, externalPrerequisites: { [targetConceptId]: links }, ...(priorities === undefined ? {} : { priorities }) });
}

/** Study priorities exist only on module courses; standalone topic courses keep the ordinary curriculum order. */
export async function studyPrioritiesForCourse(db: Db, userId: string, courseId: string, mastery: MasteryMap): Promise<Readonly<Record<string, number>> | undefined> {
  const mod = await moduleOfCourse(db, userId, courseId);
  if (mod === null) return undefined;
  const blueprint = await moduleBlueprint(db, userId, mod.id);
  if (blueprint.concepts.length === 0) return undefined;
  return Object.fromEntries(blueprint.concepts.map((concept) => [concept.conceptId, studyPriority(concept.weight, mastery[concept.conceptId] ?? "UNKNOWN")]));
}

export async function findWeakExternalPrerequisite(
  db: Db, session: StoredSession, offer: { conceptId: string; moduleId: string }, mastery: MasteryState | undefined,
) {
  if (!isWeakPrerequisite(mastery)) return null;
  const links = await listExternalPrerequisites(db, session.userId, session.courseId, session.state.concept_id);
  return links.find((link) => link.moduleId === offer.moduleId && link.conceptId === offer.conceptId) ?? null;
}

export async function storeRecommendation(db: Db, userId: string, sessionId: string, rec: NextAction): Promise<void> {
  await insertRecommendation(db, userId, { sessionId, conceptId: rec.concept_id, action: rec.action, reason: rec.reason, priority: 0 });
}

export type Route = { kind: "teach" | "practice"; conceptId: string } | { kind: "external"; conceptId: string; moduleId: string } | { kind: "complete" };

const isWeak = (s: MasteryState | undefined): boolean => s === undefined || s === "UNKNOWN" || s === "INTRODUCED";

/** Maps the policy's vocabulary onto what the session state machine can do. */
export function routeFor(rec: NextAction, mastery: MasteryMap): Route {
  switch (rec.action) {
    case "prerequisite_check":
      if (rec.module_id !== undefined) return { kind: "external", conceptId: rec.concept_id, moduleId: rec.module_id };
      return { kind: "teach", conceptId: rec.concept_id };
    case "teach":
      return { kind: "teach", conceptId: rec.concept_id };
    case "practice":
    case "review":
      return { kind: "practice", conceptId: rec.concept_id };
    case "advance":
      return { kind: isWeak(mastery[rec.concept_id]) ? "teach" : "practice", conceptId: rec.concept_id };
    case "complete":
      return { kind: "complete" };
  }
}

/** Retired template ids and retired question ids together: selection never serves either. */
export async function listExcludedIds(db: Db): Promise<string[]> {
  return [...(await listRetiredTemplateIds(db)), ...(await listRetiredQuestionIds(db))];
}

export async function seenQuestions(db: Db, userId: string): Promise<{ ids: string[]; groups: string[] }> {
  const attempts = await listUserAttempts(db, userId);
  return { ids: attempts.map((a) => a.questionId), groups: attempts.map((a) => a.variantGroup) };
}

/**
 * Transfer items are reserved for the transfer step: practice and retry never use them, because PROFICIENT
 * needs an independent transfer solve and spending the item early would make that impossible.
 * A retry with no unseen variant group degrades to any unseen non-transfer item.
 */
export function pickQuestion(
  curriculum: Curriculum,
  conceptId: string,
  purpose: "practice" | "retry" | "transfer",
  seen: { ids: string[]; groups: string[] },
  excludedTemplateIds: ReadonlySet<string> = new Set(),
  targetDifficulty?: number,
  language?: "python" | "c",
): Question | null {
  const nonTransfer: Curriculum = { ...curriculum, questions: curriculum.questions.filter((q) => !q.is_transfer) };
  const excluded = [...excludedTemplateIds];
  const pick = (c: Curriculum, p: SelectionPurpose): Question | null =>
    selectQuestion({ curriculum: c, conceptId, purpose: p, seenQuestionIds: seen.ids, seenVariantGroups: seen.groups, excludedTemplateIds: excluded, targetDifficulty, language });
  switch (purpose) {
    case "practice":
      return pick(nonTransfer, "practice");
    case "retry":
      return pick(nonTransfer, "retry") ?? pick(nonTransfer, "practice");
    case "transfer":
      return pick(curriculum, "transfer");
  }
}

/** Policy recommendation that ignores concepts with no unseen questions, so "practice more" cannot dead-end. */
export function recommendAvoidingExhausted(
  curriculum: Curriculum,
  targetConceptId: string,
  mastery: MasteryMap,
  seen: { ids: string[]; groups: string[] },
  dueForReview: readonly string[] = [],
  excludedTemplateIds: ReadonlySet<string> = new Set(),
  priorities?: Readonly<Record<string, number>>,
  language?: "python" | "c",
): NextAction {
  const adjusted: MasteryMap = { ...mastery };
  for (const c of curriculum.concepts) {
    const exhausted = pickQuestion(curriculum, c.id, "practice", seen, excludedTemplateIds, undefined, language) === null;
    if (exhausted && adjusted[c.id] !== "MASTERED") adjusted[c.id] = "PROFICIENT";
  }
  return recommendNextAction({ curriculum, targetConceptId, mastery: adjusted, dueForReview, ...(priorities === undefined ? {} : { priorities }) });
}
