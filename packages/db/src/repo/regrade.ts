import { and, asc, eq, gt, isNull, or, sql } from "drizzle-orm";
import type { AttemptOutcome, MasteryEvent, MasteryState } from "@tutorio/core";
import type { Db } from "../client";
import { attempt, learningSession, masteryEvent, masteryRecord, module, question } from "../schema";
import { job } from "../schema/jobs";
import { pastQuestion } from "../schema/past-questions";
import { attemptRegrade, questionRegradeState, studentNotice, type StudentNoticePayload } from "../schema/regrade";
import { newId } from "./ids";

export interface RegradeAttemptRow {
  id: string; userId: string; questionId: string; conceptId: string; response: string;
  outcome: AttemptOutcome; effectiveOutcome: AttemptOutcome; mode: string; createdAt: Date; maxHintLevel: number;
}

export async function getRegradeQuestion(db: Db, questionId: string) {
  const [row] = await db.select({ question, keyClass: pastQuestion.keyClass,
    retired: sql<boolean>`exists (select 1 from retired_question r where r.question_id = ${question.id} or r.question_id = coalesce(${pastQuestion.aliasOf}, ${question.id}))` })
    .from(question).leftJoin(pastQuestion, eq(pastQuestion.questionId, question.id))
    .where(eq(question.id, questionId));
  return row === undefined ? null : { ...row.question, keyClass: row.keyClass, retired: row.retired };
}

export async function listQuestionAttemptGroups(db: Db, questionId: string) {
  return db.select({ userId: attempt.userId, conceptId: attempt.conceptId }).from(attempt)
    .where(eq(attempt.questionId, questionId)).groupBy(attempt.userId, attempt.conceptId)
    .orderBy(asc(attempt.userId), asc(attempt.conceptId));
}

export async function listQuestionAttemptIds(db: Db, questionId: string, userId: string, conceptId: string): Promise<string[]> {
  const rows = await db.select({ id: attempt.id }).from(attempt)
    .where(and(eq(attempt.questionId, questionId), eq(attempt.userId, userId), eq(attempt.conceptId, conceptId)))
    .orderBy(asc(attempt.id));
  return rows.map((row) => row.id);
}

export async function listRegradeAuditAttemptIds(db: Db, questionId: string, userId: string, conceptId: string, keyVersion: number): Promise<string[]> {
  const rows = await db.select({ id: attemptRegrade.attemptId }).from(attemptRegrade)
    .innerJoin(attempt, eq(attempt.id, attemptRegrade.attemptId))
    .where(and(eq(attemptRegrade.questionId, questionId), eq(attemptRegrade.userId, userId),
      eq(attemptRegrade.keyVersion, keyVersion), eq(attempt.conceptId, conceptId)))
    .orderBy(asc(attemptRegrade.attemptId));
  return rows.map((row) => row.id);
}

export async function getQuestionRegradeState(db: Db, questionId: string) {
  const [row] = await db.select().from(questionRegradeState).where(eq(questionRegradeState.questionId, questionId));
  return row ?? null;
}

export async function getQuestionNoticeLabel(db: Db, questionId: string): Promise<string> {
  const [row] = await db.select({ number: pastQuestion.number, year: pastQuestion.year, code: module.code })
    .from(question).leftJoin(pastQuestion, eq(pastQuestion.questionId, question.id))
    .leftJoin(module, eq(module.id, pastQuestion.moduleId)).where(eq(question.id, questionId));
  if (row?.code && row.year !== null && row.number) return `${row.code} ${String(row.year)} Q${row.number}`;
  return "a question you attempted";
}

export async function listRegradeTargets(db: Db, limit: number) {
  const rows = await db.select({
    questionId: question.id, keyVersion: question.keyVersion,
    retired: sql<boolean>`exists (select 1 from retired_question r where r.question_id = ${question.id} or r.question_id = coalesce(${pastQuestion.aliasOf}, ${question.id}))`,
  }).from(question).leftJoin(pastQuestion, eq(pastQuestion.questionId, question.id))
    .leftJoin(questionRegradeState, eq(questionRegradeState.questionId, question.id))
    .where(and(or(
      sql`${question.keyVersion} > coalesce(${questionRegradeState.regradedVersion}, 0)`,
      and(sql`exists (select 1 from retired_question r where r.question_id = ${question.id} or r.question_id = coalesce(${pastQuestion.aliasOf}, ${question.id}))`,
        sql`coalesce(${questionRegradeState.voided}, false) = false`),
    ), sql`not exists (
      select 1 from ${job} active_regrade
      where active_regrade.kind = 'keys.regrade'
        and active_regrade.dedupe_key = ${question.id}
        and active_regrade.status in ('queued', 'running')
    )`)).orderBy(asc(question.id)).limit(limit);
  return rows.map((r) => ({ questionId: r.questionId, keyVersion: r.keyVersion, retired: r.retired }));
}

export async function listAttemptsForRegrade(db: Db, questionId: string, afterId: string | null, limit: number): Promise<RegradeAttemptRow[]> {
  const cursor = afterId === null ? undefined : gt(attempt.id, afterId);
  const rows = await db.select({
    id: attempt.id, userId: attempt.userId, questionId: attempt.questionId, conceptId: attempt.conceptId,
    response: attempt.response, outcome: attempt.outcome, regradedOutcome: attempt.regradedOutcome,
    mode: attempt.mode, createdAt: attempt.createdAt, maxHintLevel: attempt.maxHintLevel,
  }).from(attempt).where(and(eq(attempt.questionId, questionId), cursor))
    .orderBy(asc(attempt.id)).limit(limit);
  return rows.map((r) => ({ id: r.id, userId: r.userId, questionId: r.questionId, conceptId: r.conceptId,
    response: r.response, outcome: r.outcome, effectiveOutcome: r.regradedOutcome ?? r.outcome,
    mode: r.mode, createdAt: r.createdAt, maxHintLevel: r.maxHintLevel }));
}

export async function applyAttemptRegradeTx(tx: Db, input: {
  attemptId: string; to: AttemptOutcome | null;
  keyVersion: number; reason: "key_changed" | "retired"; now: Date;
}): Promise<boolean> {
  const [row] = await tx.select({ original: attempt.outcome, current: attempt.regradedOutcome, voidedAt: attempt.voidedAt, userId: attempt.userId, questionId: attempt.questionId })
    .from(attempt).where(eq(attempt.id, input.attemptId)).for("update");
  if (row === undefined) return false;
  if (input.reason === "retired") {
    if (row.voidedAt !== null) return false;
    await tx.update(attempt).set({ voidedAt: input.now }).where(eq(attempt.id, input.attemptId));
  } else {
    if (row.current === input.to || (row.current === null && row.original === input.to)) return false;
    await tx.update(attempt).set({ regradedOutcome: input.to, regradedAt: input.now }).where(eq(attempt.id, input.attemptId));
  }
  await tx.insert(attemptRegrade).values({ id: newId(), attemptId: input.attemptId, userId: row.userId, questionId: row.questionId,
    keyVersion: input.keyVersion, fromOutcome: row.current ?? row.original, toOutcome: input.reason === "retired" ? null : input.to,
    reason: input.reason, createdAt: input.now });
  return true;
}

export async function saveQuestionRegradeState(db: Db, input: { questionId: string; regradedVersion: number; voided: boolean; now: Date }): Promise<void> {
  await db.insert(questionRegradeState).values(input).onConflictDoUpdate({ target: questionRegradeState.questionId,
    set: { regradedVersion: input.regradedVersion, voided: input.voided, updatedAt: input.now } });
}

export async function listUnreadNotices(db: Db, userId: string, limit: number) {
  return db.select().from(studentNotice).where(and(eq(studentNotice.userId, userId), isNull(studentNotice.readAt)))
    .orderBy(asc(studentNotice.createdAt)).limit(limit);
}

/** Lesson exposure is durable in the owner-scoped session extension even when an attempt already caused INTRODUCED. */
export async function hasTaughtSession(db: Db, userId: string, conceptId: string): Promise<boolean> {
  const [row] = await db.select({ id: learningSession.id }).from(learningSession)
    .where(and(eq(learningSession.userId, userId), sql`coalesce(${learningSession.sessionData} #> '{ext,taught}', '[]'::jsonb) ? ${conceptId}`)).limit(1);
  return row !== undefined;
}

export async function upsertStudentNotice(db: Db, input: {
  userId: string; questionId: string; kind: "key_corrected" | "question_retired"; payload: Omit<StudentNoticePayload, "_version">;
  version: number | string; now: Date;
}): Promise<void> {
  const [existing] = await db.select({ id: studentNotice.id, payload: studentNotice.payload }).from(studentNotice)
    .where(and(eq(studentNotice.userId, input.userId), eq(studentNotice.questionId, input.questionId)));
  if (existing === undefined) {
    await db.insert(studentNotice).values({ id: newId(), userId: input.userId, questionId: input.questionId, conceptId: null,
      kind: input.kind, payload: { ...input.payload, _version: input.version }, createdAt: input.now });
  } else if (existing.payload["_version"] !== input.version) {
    await db.update(studentNotice).set({ id: newId(), kind: input.kind, payload: { ...input.payload, _version: input.version }, createdAt: input.now, readAt: null })
      .where(eq(studentNotice.id, existing.id));
  }
}

export async function dismissStudentNotice(db: Db, userId: string, noticeId: string, now: Date): Promise<boolean> {
  const changed = await db.update(studentNotice).set({ readAt: now })
    .where(and(eq(studentNotice.id, noticeId), eq(studentNotice.userId, userId), isNull(studentNotice.readAt)))
    .returning({ id: studentNotice.id });
  return changed.length > 0;
}

/** Creates a stable row before locking so first-time mastery corrections serialize with live evidence. */
export async function lockMasteryRecordTx(tx: Db, userId: string, conceptId: string): Promise<void> {
  await tx.insert(masteryRecord).values({ id: newId(), userId, conceptId, state: "UNKNOWN", evidenceCount: 0,
    lastEvaluatedAt: null, nextReviewAt: null, regressedAt: null }).onConflictDoNothing({ target: [masteryRecord.userId, masteryRecord.conceptId] });
  await tx.select({ id: masteryRecord.id }).from(masteryRecord)
    .where(and(eq(masteryRecord.userId, userId), eq(masteryRecord.conceptId, conceptId))).for("update");
}

/** Lock several concepts in one global order for session transactions that evaluate several concepts at once. */
export async function lockMasteryRecordsTx(tx: Db, userId: string, conceptIds: readonly string[]): Promise<void> {
  for (const id of [...new Set(conceptIds)].sort()) await lockMasteryRecordTx(tx, userId, id);
}

export async function applyMasteryCorrectionTx(tx: Db, input: {
  userId: string; conceptId: string; state: MasteryState; event: MasteryEvent | null;
  evidenceCount: number; nextReviewAt: Date | null; now: Date;
}): Promise<boolean> {
  await lockMasteryRecordTx(tx, input.userId, input.conceptId);
  const [record] = await tx.select().from(masteryRecord)
    .where(and(eq(masteryRecord.userId, input.userId), eq(masteryRecord.conceptId, input.conceptId))).for("update");
  if (record === undefined) return false;
  if (input.event !== null && record.state !== input.event.from_state) return false;
  await tx.update(masteryRecord).set({ state: input.state, evidenceCount: input.evidenceCount, nextReviewAt: input.nextReviewAt,
    lastEvaluatedAt: input.now, regressedAt: input.state === "REGRESSED" ? record.regressedAt ?? input.now : null })
    .where(eq(masteryRecord.id, record.id));
  if (input.event !== null) await tx.insert(masteryEvent).values({ id: newId(), userId: input.userId,
    conceptId: input.conceptId, fromState: input.event.from_state, toState: input.event.to_state,
    rule: input.event.rule, evidenceAttemptIds: input.event.evidence_attempt_ids, createdAt: input.now });
  return true;
}
