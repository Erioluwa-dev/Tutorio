import {
  applyMasteryResult,
  getMasteryRecord,
  insertRecommendation,
  listMasteryAttempts,
  listMasteryRecords,
  listUserAttempts,
  type Db,
} from "@tutorio/db";
import {
  computeMastery,
  recommendNextAction,
  selectQuestion,
  type Curriculum,
  type MasteryAttempt,
  type MasteryResult,
  type MasteryState,
  type NextAction,
  type Question,
  type SelectionPurpose,
} from "@tutorio/core";
import type { Env } from "./env";

export type MasteryMap = Record<string, MasteryState>;

export async function masteryMap(db: Db, userId: string): Promise<MasteryMap> {
  const map: MasteryMap = {};
  for (const r of await listMasteryRecords(db, userId)) map[r.conceptId] = r.state;
  return map;
}

export interface MasteryComputation {
  result: MasteryResult;
  counted: number;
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
): Promise<MasteryComputation> {
  const record = await getMasteryRecord(db, userId, conceptId);
  const current = record?.state ?? "UNKNOWN";
  const attempts = [...(await listMasteryAttempts(db, userId, conceptId)), ...extra];
  const result = computeMastery({
    concept_id: conceptId,
    current_state: current,
    taught: taught || current !== "UNKNOWN",
    attempts,
  });
  return { result, counted: attempts.filter((a) => a.outcome !== "insufficient_evidence").length };
}

export async function applyFor(env: Env, db: Db, userId: string, conceptId: string, taught: boolean): Promise<MasteryResult> {
  const { result, counted } = await computeFor(db, userId, conceptId, taught);
  await applyMasteryResult(db, userId, conceptId, result, env.now(), counted);
  return result;
}

export function recommend(curriculum: Curriculum, targetConceptId: string, mastery: MasteryMap): NextAction {
  return recommendNextAction({ curriculum, targetConceptId, mastery });
}

export async function storeRecommendation(db: Db, userId: string, sessionId: string, rec: NextAction): Promise<void> {
  await insertRecommendation(db, userId, { sessionId, conceptId: rec.concept_id, action: rec.action, reason: rec.reason, priority: 0 });
}

export type Route = { kind: "teach" | "practice"; conceptId: string } | { kind: "complete" };

const isWeak = (s: MasteryState | undefined): boolean => s === undefined || s === "UNKNOWN" || s === "INTRODUCED";

/** Maps the policy's vocabulary onto what the session state machine can do. */
export function routeFor(rec: NextAction, mastery: MasteryMap): Route {
  switch (rec.action) {
    case "teach":
    case "prerequisite_check":
      return { kind: "teach", conceptId: rec.concept_id };
    case "practice":
      return { kind: "practice", conceptId: rec.concept_id };
    case "advance":
      return { kind: isWeak(mastery[rec.concept_id]) ? "teach" : "practice", conceptId: rec.concept_id };
    case "complete":
      return { kind: "complete" };
  }
}

export async function seenQuestions(db: Db, userId: string): Promise<{ ids: string[]; groups: string[] }> {
  const attempts = await listUserAttempts(db, userId);
  return { ids: attempts.map((a) => a.questionId), groups: attempts.map((a) => a.variantGroup) };
}

/**
 * Transfer items are kept for the transfer step, so practice and retry prefer other questions and only
 * dip into them when nothing else is left. A retry with no unseen variant group degrades to any unseen item.
 */
export function pickQuestion(
  curriculum: Curriculum,
  conceptId: string,
  purpose: "practice" | "retry" | "transfer",
  seen: { ids: string[]; groups: string[] },
): Question | null {
  const nonTransfer: Curriculum = { ...curriculum, questions: curriculum.questions.filter((q) => !q.is_transfer) };
  const pick = (c: Curriculum, p: SelectionPurpose): Question | null =>
    selectQuestion({ curriculum: c, conceptId, purpose: p, seenQuestionIds: seen.ids, seenVariantGroups: seen.groups });
  switch (purpose) {
    case "practice":
      return pick(nonTransfer, "practice") ?? pick(curriculum, "practice");
    case "retry":
      return pick(nonTransfer, "retry") ?? pick(nonTransfer, "practice") ?? pick(curriculum, "retry") ?? pick(curriculum, "practice");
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
): NextAction {
  const adjusted: MasteryMap = { ...mastery };
  for (const c of curriculum.concepts) {
    const exhausted = pickQuestion(curriculum, c.id, "practice", seen) === null;
    if (exhausted && adjusted[c.id] !== "MASTERED") adjusted[c.id] = "PROFICIENT";
  }
  return recommendNextAction({ curriculum, targetConceptId, mastery: adjusted });
}
