import { and, asc, eq, inArray, isNull } from "drizzle-orm";
import {
  answersAgree,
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
import { question, questionReport } from "../schema";
import { pastQuestion, questionKeyEvidence } from "../schema/past-questions";
import { EXTRACTED_SOURCES } from "./curriculum";
import { newId } from "./ids";

/**
 * Evidence on a question's key (C-4, E-006). Callers only ever add or withdraw evidence; the status, rule, version and
 * stored key are recomputed here from the evidence and the open wrong-answer reports, through core `resolveKey`.
 */

export type KeyEvidenceRow = typeof questionKeyEvidence.$inferSelect;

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
export async function recomputeKeyStatusTx(tx: Db, questionId: string, now: Date, visited: Set<string> = new Set()): Promise<Recomputed> {
  visited.add(questionId);
  const [q] = await tx
    .select({
      source: question.source,
      answerType: question.answerType,
      grading: question.grading,
      expectedAnswer: question.expectedAnswer,
      rubric: question.rubric,
      keyStatus: question.keyStatus,
      keyVersion: question.keyVersion,
      keyRule: question.keyRule,
    })
    .from(question)
    .where(eq(question.id, questionId))
    .for("update");
  if (q === undefined) throw new Error("question not found");

  // An alias resolves from its target's evidence and reports (and keeps any open reports of its own).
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
    .select()
    .from(questionKeyEvidence)
    .where(and(eq(questionKeyEvidence.questionId, source), isNull(questionKeyEvidence.withdrawnAt)))
    .orderBy(asc(questionKeyEvidence.createdAt), asc(questionKeyEvidence.id));
  const reports = await tx
    .select({ id: questionReport.id, createdAt: questionReport.createdAt })
    .from(questionReport)
    .where(and(inArray(questionReport.questionId, [...new Set([source, questionId])]), eq(questionReport.status, "open"), eq(questionReport.reason, "wrong_answer")));

  const grading = q.grading ?? undefined;
  const resolution = resolveKey({
    keyClass: keyClass ?? legacyKeyClass(q.answerType),
    legacy,
    evidence: evidence.map(toKeyEvidence),
    openWrongAnswerReports: reports.map((r) => ({ id: r.id, created_at: r.createdAt.toISOString() })),
    sameAnswer: (a, b) => answersAgree({ answer_type: q.answerType, ...(grading !== undefined && { grading }) }, a, b),
  });

  // A null key leaves the stored key as it is (a legacy question keeps its authored key).
  const key = resolution.key;
  const expectedAnswer = key?.kind === "answer" ? key.answer : q.expectedAnswer;
  const rubric = key?.kind === "marking" ? toRubric(key.scheme) : q.rubric;
  const keyChanged = expectedAnswer !== q.expectedAnswer || stableJson(rubric) !== stableJson(q.rubric);
  const changed = keyChanged || resolution.status !== q.keyStatus;
  const version = changed ? q.keyVersion + 1 : q.keyVersion;
  const rule = resolution.rule === "legacy" ? null : resolution.rule;
  if (changed || rule !== q.keyRule) {
    await tx
      .update(question)
      .set({ keyStatus: resolution.status, keyRule: rule, keyVersion: version, keyUpdatedAt: now, expectedAnswer, rubric })
      .where(eq(question.id, questionId));
  }

  const aliases = await tx.select({ id: pastQuestion.questionId }).from(pastQuestion).where(eq(pastQuestion.aliasOf, questionId));
  for (const a of aliases) {
    if (!visited.has(a.id)) await recomputeKeyStatusTx(tx, a.id, now, visited);
  }
  return { status: resolution.status, version, changed, resolution };
}

/** Recomputes a question's key status from its active evidence and open wrong-answer reports. */
export async function recomputeKeyStatus(db: Db, questionId: string, now: Date): Promise<KeyRecompute> {
  const r = await db.transaction((tx) => recomputeKeyStatusTx(tx, questionId, now));
  return { status: r.status, version: r.version, changed: r.changed };
}

/** Appends one evidence row (stamped with the current key version) and recomputes, in one transaction. */
export async function addKeyEvidence(db: Db, input: NewKeyEvidence, now: Date): Promise<{ evidenceId: string; resolution: KeyResolution; versionChanged: boolean }> {
  checkEvidence(input);
  return db.transaction(async (tx) => {
    const [q] = await tx.select({ keyVersion: question.keyVersion }).from(question).where(eq(question.id, input.questionId)).for("update");
    if (q === undefined) throw new Error("question not found");
    const value = input.value ?? null;
    const evidenceId = newId();
    await tx.insert(questionKeyEvidence).values({
      id: evidenceId,
      questionId: input.questionId,
      keyVersion: q.keyVersion,
      source: input.source,
      verdict: input.verdict,
      answer: value?.kind === "answer" ? value.answer : null,
      marking: value?.kind === "marking" ? value.scheme : null,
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
  });
}

/**
 * Withdraws evidence (for example everything an upload contributed, when it is deleted) and recomputes every
 * affected question. Rows are kept for the audit trail. Returns how many rows were withdrawn now.
 */
export async function withdrawKeyEvidence(db: Db, where: { uploadId: string } | { evidenceIds: readonly string[] }, now: Date): Promise<number> {
  if ("evidenceIds" in where && where.evidenceIds.length === 0) return 0;
  return db.transaction(async (tx) => {
    const match = "uploadId" in where ? eq(questionKeyEvidence.uploadId, where.uploadId) : inArray(questionKeyEvidence.id, [...where.evidenceIds]);
    const rows = await tx
      .update(questionKeyEvidence)
      .set({ withdrawnAt: now })
      .where(and(match, isNull(questionKeyEvidence.withdrawnAt)))
      .returning({ questionId: questionKeyEvidence.questionId });
    await recomputeKeyStatusesTx(tx, rows.map((r) => r.questionId), now);
    return rows.length;
  });
}

/** Every evidence row of a question, withdrawn ones included, oldest first. */
export async function listKeyEvidence(db: Db, questionId: string): Promise<KeyEvidenceRow[]> {
  return db
    .select()
    .from(questionKeyEvidence)
    .where(eq(questionKeyEvidence.questionId, questionId))
    .orderBy(asc(questionKeyEvidence.createdAt), asc(questionKeyEvidence.id));
}

/** Recomputes several questions in the caller's transaction (used when reports close). */
export async function recomputeKeyStatusesTx(tx: Db, questionIds: readonly string[], now: Date): Promise<void> {
  const visited = new Set<string>();
  for (const id of [...new Set(questionIds)].sort()) {
    if (!visited.has(id)) await recomputeKeyStatusTx(tx, id, now, visited);
  }
}
