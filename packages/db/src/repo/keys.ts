import { and, asc, desc, eq, getTableColumns, inArray, isNotNull, isNull, or, sql, type SQL } from "drizzle-orm";
import {
  answersAgree,
  canonicalKey,
  legacyKeyClass,
  resolveKey,
  toRubric,
  type KeyClass,
  type KeyEvidence,
  type KeyEvidenceSource,
  type KeyResolution,
  type KeyStatus,
  type KeyValue,
  type KeyVerdict,
} from "@tutorio/core";
import type { Db } from "../client";
import { materialUpload, question, questionReport } from "../schema";
import { pastQuestion, questionKeyEvidence } from "../schema/past-questions";
import { EXTRACTED_SOURCES } from "./curriculum";
import { newId } from "./ids";
import { lockModuleRowsTx } from "./modules";
import { clearAgentRunOutput } from "./telemetry";

/**
 * Evidence on a question's key (C-4, E-006). Callers only ever add or withdraw evidence; the status, rule, version and
 * stored key are recomputed here from the evidence and the open wrong-answer reports, through core `resolveKey`.
 */

const { legacyBaseline: _legacyBaseline, ...evidenceColumns } = getTableColumns(questionKeyEvidence);
export type KeyEvidenceRow = Omit<typeof questionKeyEvidence.$inferSelect, "legacyBaseline">;
type LegacyBaseline = NonNullable<typeof questionKeyEvidence.$inferSelect["legacyBaseline"]>;

export interface NewKeyEvidence {
  questionId: string;
  source: KeyEvidenceSource;
  verdict: KeyVerdict;
  value?: KeyValue | null;
  targetKey?: string | null;
  provider?: string | null;
  model?: string | null;
  traceId?: string | null;
  actorId?: string | null;
  actorRole?: "admin" | "teacher" | null;
  uploadId?: string | null;
  note?: string | null;
  confidence?: number | null;
}

export interface KeyRecompute {
  status: KeyStatus | null;
  version: number;
  changed: boolean;
}


/** Alias chains are one hop in practice; the bound only guards against a bad row. */
const MAX_ALIAS_HOPS = 5;

/** The canonical question and its one-hop aliases can hold keys, paper claims and review history. */
export const questionFamily = (id: string | SQL): SQL =>
  sql`(select pqa.question_id from past_question pqa where pqa.alias_of = ${id} union all select ${id})`;

export async function canonicalQuestionId(db: Db, id: string): Promise<string> {
  const [row] = await db.select({ aliasOf: pastQuestion.aliasOf }).from(pastQuestion).where(eq(pastQuestion.questionId, id));
  return row?.aliasOf ?? id;
}

const VERDICTS_BY_SOURCE: Record<KeyEvidenceSource, readonly KeyVerdict[]> = {
  mark_scheme: ["proposes"],
  tool: ["proposes"],
  solve: ["proposes", "unsure"],
  ai_marking_points: ["proposes"],
  ai_review: ["approves", "rejects", "unsure"],
  human: ["verify", "dispute"],
};

/** Shape checks so the rules never see a row they were not written for. Violations are programming errors. */
function checkEvidence(input: NewKeyEvidence): void {
  const problem = (msg: string): never => {
    throw new Error(`invalid key evidence: ${msg}`);
  };
  if (!VERDICTS_BY_SOURCE[input.source].includes(input.verdict)) problem(`${input.source} cannot ${input.verdict}`);
  const value = input.value ?? null;
  if (input.verdict === "proposes" && value === null) problem("a proposal needs a value");
  if (input.source === "ai_marking_points" && value?.kind !== "marking") problem("AI marking points need a marking scheme");
  if (input.source === "ai_review" && (input.targetKey ?? null) === null) problem("a review needs the key it is about");
  if (input.source === "human" && (input.actorRole ?? null) === null) problem("a human decision needs the reviewer's role");
  if (input.source !== "human" && (input.actorRole ?? null) !== null) problem("only human evidence has a reviewer role");
  if (input.verdict === "dispute" && value !== null) problem("a dispute carries no key");
}

function toKeyEvidence(r: KeyEvidenceRow): KeyEvidence {
  const value: KeyValue | null = r.answer !== null ? { kind: "answer", answer: r.answer } : r.marking !== null ? { kind: "marking", scheme: r.marking } : null;
  return {
    id: r.id,
    source: r.source,
    verdict: r.verdict,
    value,
    target_key: r.targetKey,
    provider: r.provider,
    model: r.model,
    actor_role: r.actorRole === "admin" || r.actorRole === "teacher" ? r.actorRole : null,
    created_at: r.createdAt.toISOString(),
  };
}

/** JSON with sorted object keys: jsonb does not keep key order, so plain stringify would see false changes. */
function stableJson(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(stableJson).join(",")}]`;
  if (v !== null && typeof v === "object") {
    const entries = Object.entries(v as Record<string, unknown>)
      .filter(([, x]) => x !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([k, x]) => `${JSON.stringify(k)}:${stableJson(x)}`).join(",")}}`;
  }
  return v === undefined ? "null" : JSON.stringify(v);
}

interface Recomputed extends KeyRecompute {
  resolution: KeyResolution;
}

/**
 * Recomputes one question's key inside an open transaction (the caller's). Locks the question row, so concurrent
 * evidence on one question is applied one at a time. Aliases of the question (D-21) are recomputed after it.
 */
export async function recomputeKeyStatusTx(
  tx: Db, questionId: string, now: Date, options: { visited?: Set<string>; legacyBaseline?: LegacyBaseline; clearMissingKey?: boolean } = {},
): Promise<Recomputed> {
  const visited = options.visited ?? new Set<string>();
  visited.add(questionId);
  const [q] = await tx
    .select({
      source: question.source,
      answerType: question.answerType,
      grading: question.grading,
      expectedAnswer: question.expectedAnswer,
      rubric: question.rubric,
      keyStatus: question.keyStatus,
      keyMarking: question.keyMarking,
      keyVersion: question.keyVersion,
      keyRule: question.keyRule,
    })
    .from(question)
    .where(eq(question.id, questionId))
    .for("no key update");
  if (q === undefined) throw new Error("question not found");

  // An alias resolves from the evidence and open reports of its canonical question.
  let source = questionId;
  let keyClass: KeyClass | null = null;
  let [pq] = await tx.select({ keyClass: pastQuestion.keyClass, aliasOf: pastQuestion.aliasOf }).from(pastQuestion).where(eq(pastQuestion.questionId, questionId));
  keyClass = pq?.keyClass ?? null;
  for (let hop = 0; pq?.aliasOf != null && hop < MAX_ALIAS_HOPS && pq.aliasOf !== source; hop++) {
    source = pq.aliasOf;
    [pq] = await tx.select({ keyClass: pastQuestion.keyClass, aliasOf: pastQuestion.aliasOf }).from(pastQuestion).where(eq(pastQuestion.questionId, source));
    keyClass = pq?.keyClass ?? keyClass;
  }

  const legacy = !(EXTRACTED_SOURCES as readonly string[]).includes(q.source);
  const evidence = await tx
    .select(evidenceColumns)
    .from(questionKeyEvidence)
    .where(and(eq(questionKeyEvidence.questionId, source), isNull(questionKeyEvidence.withdrawnAt)))
    .orderBy(asc(questionKeyEvidence.createdAt), asc(questionKeyEvidence.id));
  const reports = await tx
    .select({ id: questionReport.id, createdAt: questionReport.createdAt })
    .from(questionReport)
    .where(and(sql`${questionReport.questionId} in ${questionFamily(source)}`, eq(questionReport.status, "open"), eq(questionReport.reason, "wrong_answer")));

  const grading = q.grading ?? undefined;
  const resolution = resolveKey({
    keyClass: keyClass ?? legacyKeyClass(q.answerType),
    legacy,
    evidence: evidence.map(toKeyEvidence),
    openWrongAnswerReports: reports.map((r) => ({ id: r.id, created_at: r.createdAt.toISOString() })),
    sameAnswer: (a, b) => answersAgree({ answer_type: q.answerType, ...(grading !== undefined && { grading }) }, a, b),
  });

  // When consent is withdrawn, a removed source's cached answer or rubric must not outlive its evidence.
  const key = resolution.key;
  const baseline = legacy && options.legacyBaseline !== undefined ? options.legacyBaseline : q;
  const clear = !legacy && options.clearMissingKey === true;
  const expectedAnswer = key?.kind === "answer" ? key.answer : clear ? null : baseline.expectedAnswer;
  const markingChanged = key?.kind === "marking"
    ? q.keyMarking === null || canonicalKey(key) !== canonicalKey({ kind: "marking", scheme: q.keyMarking })
    : q.keyMarking !== null;
  const keyMarking = key?.kind === "marking" ? (markingChanged ? key.scheme : q.keyMarking) : null;
  const rubric = keyMarking === null ? clear ? null : baseline.rubric : toRubric(keyMarking);
  const keyChanged = markingChanged || expectedAnswer !== q.expectedAnswer || stableJson(rubric) !== stableJson(q.rubric);
  const changed = keyChanged || resolution.status !== q.keyStatus;
  const version = changed ? q.keyVersion + 1 : q.keyVersion;
  const rule = resolution.rule === "legacy" ? null : resolution.rule;
  if (changed || rule !== q.keyRule) {
    await tx
      .update(question)
      .set({ keyStatus: resolution.status, keyRule: rule, keyVersion: version, keyUpdatedAt: now, expectedAnswer, rubric, keyMarking })
      .where(eq(question.id, questionId));
  }

  const aliases = await tx.select({ id: pastQuestion.questionId }).from(pastQuestion)
    .where(and(eq(pastQuestion.aliasOf, questionId), isNull(pastQuestion.scrubbedAt)));
  for (const a of aliases) {
    if (!visited.has(a.id)) await recomputeKeyStatusTx(tx, a.id, now, { ...options, visited });
  }
  return { status: resolution.status, version, changed, resolution };
}

/** Recomputes a question's key status from its active evidence and open wrong-answer reports. */
export async function recomputeKeyStatus(db: Db, questionId: string, now: Date): Promise<KeyRecompute> {
  const r = await db.transaction(async (tx) => {
    await lockPastQuestionModule(tx, questionId);
    await lockKeyQuestionRowsTx(tx, [questionId]);
    return recomputeKeyStatusTx(tx, questionId, now);
  });
  return { status: r.status, version: r.version, changed: r.changed };
}

/** Appends one evidence row (stamped with the current key version) and recomputes, in one transaction. */
export function addKeyEvidence(db: Db, input: NewKeyEvidence, now: Date): Promise<{ evidenceId: string; resolution: KeyResolution; versionChanged: boolean }> {
  return db.transaction(async (tx) => {
    await lockPastQuestionModule(tx, input.questionId);
    await lockKeyQuestionRowsTx(tx, [input.questionId]);
    return addKeyEvidenceTx(tx, input, now);
  });
}

/** Adds evidence inside a caller transaction that also changes reports or sharing state. */
export async function addKeyEvidenceTx(tx: Db, input: NewKeyEvidence, now: Date, evidenceId = newId()): Promise<{ evidenceId: string; resolution: KeyResolution; versionChanged: boolean }> {
  checkEvidence(input);
  const [q] = await tx.select({
    keyVersion: question.keyVersion, source: question.source, expectedAnswer: question.expectedAnswer, rubric: question.rubric,
  }).from(question).where(eq(question.id, input.questionId)).for("no key update");
  if (q === undefined) throw new Error("question not found");
  const value = input.value ?? null;
  let legacyBaseline: LegacyBaseline | null = null;
  if (input.source === "human" && input.verdict === "verify" && value !== null &&
    !(EXTRACTED_SOURCES as readonly string[]).includes(q.source)) {
    const [prior] = await tx.select({ id: questionKeyEvidence.id }).from(questionKeyEvidence).where(and(
      eq(questionKeyEvidence.questionId, input.questionId), eq(questionKeyEvidence.source, "human"), eq(questionKeyEvidence.verdict, "verify"),
      isNull(questionKeyEvidence.withdrawnAt), or(isNotNull(questionKeyEvidence.answer), isNotNull(questionKeyEvidence.marking)),
    )).limit(1);
    if (prior === undefined) legacyBaseline = { expectedAnswer: q.expectedAnswer, rubric: q.rubric };
  }
  await tx.insert(questionKeyEvidence).values({
    id: evidenceId,
    questionId: input.questionId,
    keyVersion: q.keyVersion,
    source: input.source,
    verdict: input.verdict,
    answer: value?.kind === "answer" ? value.answer : null,
    marking: value?.kind === "marking" ? value.scheme : null,
    legacyBaseline,
    targetKey: input.targetKey ?? null,
    provider: input.provider ?? null,
    model: input.model ?? null,
    traceId: input.traceId ?? null,
    actorId: input.actorId ?? null,
    actorRole: input.actorRole ?? null,
    uploadId: input.uploadId ?? null,
    note: input.note ?? null,
    confidence: input.confidence ?? null,
    createdAt: now,
  });
  const r = await recomputeKeyStatusTx(tx, input.questionId, now);
  return { evidenceId, resolution: r.resolution, versionChanged: r.changed };
}

/** Withdraws all human evidence with the question already locked, keeping its audit history. */
export async function clearHumanKeyEvidenceTx(tx: Db, questionId: string, now: Date): Promise<KeyStatus | null> {
  const withdrawn = await tx.update(questionKeyEvidence).set({ withdrawnAt: now })
    .where(and(eq(questionKeyEvidence.questionId, questionId), eq(questionKeyEvidence.source, "human"), isNull(questionKeyEvidence.withdrawnAt)))
    .returning({ legacyBaseline: questionKeyEvidence.legacyBaseline });
  const baseline = withdrawn.find((row) => row.legacyBaseline !== null)?.legacyBaseline;
  return (await recomputeKeyStatusTx(tx, questionId, now, baseline == null ? {} : { legacyBaseline: baseline })).status;
}

/** Orders mutations serialized on the question even if their clocks tie or arrive out of order. */
export async function afterLastHumanDecision(tx: Db, questionId: string, now: Date): Promise<Date> {
  const [last] = await tx.select({ at: questionKeyEvidence.createdAt }).from(questionKeyEvidence)
    .where(and(eq(questionKeyEvidence.questionId, questionId), eq(questionKeyEvidence.source, "human")))
    .orderBy(desc(questionKeyEvidence.createdAt)).limit(1);
  return last !== undefined && last.at >= now ? new Date(last.at.getTime() + 1) : now;
}

/** Review and sharing changes take the module lock before locking an extracted question. */
export async function lockPastQuestionModule(tx: Db, questionId: string): Promise<void> {
  const [item] = await tx.select({ moduleId: pastQuestion.moduleId }).from(pastQuestion).where(eq(pastQuestion.questionId, questionId));
  if (item !== undefined) await lockModuleRowsTx(tx, [item.moduleId]);
}

/** Lock canonical rows before aliases, using the same order as recomputation. */
export async function lockKeyQuestionRowsTx(tx: Db, ids: readonly string[]): Promise<void> {
  if (ids.length === 0) return;
  const past = await tx.select({ id: pastQuestion.questionId, parent: pastQuestion.aliasOf })
    .from(pastQuestion).where(inArray(pastQuestion.questionId, [...new Set(ids)]));
  const aliases = past.filter((row) => row.parent !== null);
  const aliasIds = new Set(aliases.map(({ id }) => id));
  const canonical = [...new Set([...ids.filter((id) => !aliasIds.has(id)), ...aliases.flatMap(({ parent }) => parent === null ? [] : [parent])])];
  for (const group of [canonical, [...aliasIds]]) {
    if (group.length > 0) {
      await tx.select({ id: question.id }).from(question).where(inArray(question.id, group))
        .orderBy(asc(question.id)).for("no key update");
    }
  }
}

/**
 * Withdraws evidence (for example everything an upload contributed, when it is deleted) and recomputes every
 * affected question. Rows are kept for the audit trail. Returns how many rows were withdrawn now.
 */
export async function withdrawKeyEvidence(db: Db, where: { uploadId: string } | { evidenceIds: readonly string[] }, now: Date): Promise<number> {
  if ("evidenceIds" in where && where.evidenceIds.length === 0) return 0;
  return db.transaction(async (tx) => {
    const match = "uploadId" in where ? eq(questionKeyEvidence.uploadId, where.uploadId) : inArray(questionKeyEvidence.id, [...where.evidenceIds]);
    const active = and(match, isNull(questionKeyEvidence.withdrawnAt));
    const targets = () => tx.selectDistinct({ id: questionKeyEvidence.questionId, moduleId: pastQuestion.moduleId })
      .from(questionKeyEvidence)
      .leftJoin(pastQuestion, eq(pastQuestion.questionId, questionKeyEvidence.questionId))
      .where(active);
    const before = await targets();
    const moduleIds = new Set(before.flatMap(({ moduleId }) => moduleId === null ? [] : [moduleId]));
    if ("uploadId" in where) {
      const [upload] = await tx.select({ moduleId: materialUpload.moduleId }).from(materialUpload).where(eq(materialUpload.id, where.uploadId));
      if (upload?.moduleId != null) moduleIds.add(upload.moduleId);
    }
    await lockModuleRowsTx(tx, [...moduleIds]);
    const ids = (await targets()).filter(({ moduleId }) => moduleId === null || moduleIds.has(moduleId)).map(({ id }) => id);
    if (ids.length === 0) return 0;
    await lockKeyQuestionRowsTx(tx, ids);
    const rows = await tx
      .update(questionKeyEvidence)
      .set({ withdrawnAt: now })
      .where(and(active, inArray(questionKeyEvidence.questionId, ids)))
      .returning({ questionId: questionKeyEvidence.questionId });
    await recomputeKeyStatusesTx(tx, rows.map((r) => r.questionId), now, { clearMissingKey: true });
    return rows.length;
  });
}

/** Scrub old payloads while the uploaded evidence still links the file to its extracted questions. */
export async function clearExtractedUploadRunOutput(tx: Db, uploadId: string): Promise<void> {
  const rows = await tx.selectDistinct({ questionId: question.id }).from(questionKeyEvidence)
    .innerJoin(question, eq(question.id, questionKeyEvidence.questionId))
    .where(and(eq(questionKeyEvidence.uploadId, uploadId), inArray(question.source, [...EXTRACTED_SOURCES])));
  await clearAgentRunOutput(tx, [`upload:${uploadId}`, `material:${uploadId}`, ...rows.map(({ questionId }) => `question:${questionId}`)]);
}

/** Every evidence row of a question, withdrawn ones included, oldest first. */
export async function listKeyEvidence(db: Db, questionId: string): Promise<KeyEvidenceRow[]> {
  return db
    .select(evidenceColumns)
    .from(questionKeyEvidence)
    .where(eq(questionKeyEvidence.questionId, questionId))
    .orderBy(asc(questionKeyEvidence.createdAt), asc(questionKeyEvidence.id));
}

/** Recomputes several questions in the caller's transaction (used when reports close). */
export async function recomputeKeyStatusesTx(tx: Db, questionIds: readonly string[], now: Date, options: { clearMissingKey?: boolean } = {}): Promise<void> {
  const visited = new Set<string>();
  for (const id of [...new Set(questionIds)].sort()) {
    if (!visited.has(id)) await recomputeKeyStatusTx(tx, id, now, { ...options, visited });
  }
}
