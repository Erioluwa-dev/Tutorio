import { and, asc, eq, inArray, isNotNull, isNull, sql } from "drizzle-orm";
import type { KeyClass, KeyStatus, PastItemType } from "@tutorio/core";
import type { Db } from "../client";
import { materialChunk, materialChunkConcept, materialUpload, module, question, questionReport, type QuestionOptionJson } from "../schema";
import { keyJobState, keySpend, markSchemeLink, type MarkSchemeLinkStatus } from "../schema/key-jobs";
import { pastPaper, pastQuestion, pastQuestionContribution, questionKeyEvidence, questionStem } from "../schema/past-questions";
import { questionFamily } from "./keys";
import { sharedPastQuestion } from "./past-questions";

/**
 * Bookkeeping for background key resolution (E-007): the per-module daily budget (D-33), when an item may run again,
 * and mark-scheme links (D-22). Evidence is written only through `repo/keys.ts`.
 */

/** The UTC day a spend is counted against, as `YYYY-MM-DD`. */
export const utcDay = (now: Date): string => now.toISOString().slice(0, 10);

export interface KeySpendLimits {
  calls: number;
  tokens: number;
}

/**
 * Reserves one model call against a module's spend for the UTC day, atomically: the row is created or incremented
 * only while both counters are under their limits, so concurrent runners can never overspend. False when spent.
 */
export async function reserveKeyCall(db: Db, moduleId: string, now: Date, limits: KeySpendLimits): Promise<boolean> {
  if (limits.calls <= 0) return false;
  const rows = await db
    .insert(keySpend)
    .values({ moduleId, day: utcDay(now), calls: 1, tokens: 0 })
    .onConflictDoUpdate({
      target: [keySpend.moduleId, keySpend.day],
      set: { calls: sql`${keySpend.calls} + 1` },
      setWhere: sql`${keySpend.calls} < ${limits.calls} AND ${keySpend.tokens} < ${limits.tokens}`,
    })
    .returning({ calls: keySpend.calls });
  return rows.length > 0;
}

/** Adds the tokens a call actually used (after it ran) to the day's spend. */
export async function addKeyTokens(db: Db, moduleId: string, now: Date, tokens: number): Promise<void> {
  if (tokens <= 0) return;
  await db
    .insert(keySpend)
    .values({ moduleId, day: utcDay(now), calls: 0, tokens })
    .onConflictDoUpdate({ target: [keySpend.moduleId, keySpend.day], set: { tokens: sql`${keySpend.tokens} + ${tokens}` } });
}

export async function getKeySpend(db: Db, moduleId: string, day: string): Promise<{ calls: number; tokens: number }> {
  const [row] = await db.select({ calls: keySpend.calls, tokens: keySpend.tokens }).from(keySpend).where(and(eq(keySpend.moduleId, moduleId), eq(keySpend.day, day)));
  return row ?? { calls: 0, tokens: 0 };
}

export type KeyJobStateRow = typeof keyJobState.$inferSelect;

export async function getKeyJobState(db: Db, questionId: string): Promise<KeyJobStateRow | null> {
  const [row] = await db.select().from(keyJobState).where(eq(keyJobState.questionId, questionId));
  return row ?? null;
}

/**
 * Records how a run (or a skipped run) ended. `countRun` adds one to the window's runs; `nextEligibleAt` is when the
 * sweep may pick the item again. `outcome` is a code, never content.
 */
export async function recordKeyRun(db: Db, questionId: string, input: { now: Date; outcome: string; countRun: boolean; nextEligibleAt: Date }): Promise<KeyJobStateRow> {
  const [row] = await db
    .insert(keyJobState)
    .values({ questionId, runs: input.countRun ? 1 : 0, lastRunAt: input.countRun ? input.now : null, nextEligibleAt: input.nextEligibleAt, lastOutcome: input.outcome })
    .onConflictDoUpdate({
      target: keyJobState.questionId,
      set: {
        runs: input.countRun ? sql`${keyJobState.runs} + 1` : sql`${keyJobState.runs}`,
        lastRunAt: input.countRun ? input.now : sql`${keyJobState.lastRunAt}`,
        nextEligibleAt: input.nextEligibleAt,
        lastOutcome: input.outcome,
      },
    })
    .returning();
  if (row === undefined) throw new Error("key job state not written");
  return row;
}

/** Starts a fresh window for items that have new reason to run (a mark scheme, a closed report): runs 0, eligible now. */
export async function makeKeysEligible(db: Db, questionIds: readonly string[], now: Date): Promise<void> {
  const ids = [...new Set(questionIds)];
  if (ids.length === 0) return;
  await db
    .insert(keyJobState)
    .values(ids.map((questionId) => ({ questionId, runs: 0, nextEligibleAt: now })))
    .onConflictDoUpdate({ target: keyJobState.questionId, set: { runs: 0, nextEligibleAt: now } });
}

export interface KeyCandidate {
  questionId: string;
  moduleId: string;
  /** The earliest active contributor: the job runs on their behalf (agent_run rows, notes passages). */
  userId: string;
  /** The window was used up or there is new evidence: the item starts a fresh window of runs. */
  freshWindow: boolean;
}

/**
 * Items the sweep should enqueue `keys.resolve` for (E-007 acceptance 2): confirmed, not scrubbed, not an alias, not
 * `needs_diagram`, `unkeyed` or `proposed`, with an active contributor, and eligible now. Eligible means never run;
 * or due with runs left in the window; or the window's 24-hour wait is over; or, whatever the runs, a mark-scheme
 * row was added or a wrong-answer report was closed since the last run.
 */
export async function listKeyCandidates(db: Db, opts: { now: Date; maxRuns: number; windowMs: number; limit: number }): Promise<KeyCandidate[]> {
  // Raw timestamps go in as ISO text with a cast: postgres-js does not bind a Date inside a raw `sql` fragment.
  const nowAt = sql`${opts.now.toISOString()}::timestamptz`;
  const windowStart = sql`${new Date(opts.now.getTime() - opts.windowMs).toISOString()}::timestamptz`;
  const contributor = sql<string | null>`(select ${pastQuestionContribution.userId} from ${pastQuestionContribution} where ${pastQuestionContribution.questionId} in ${questionFamily(sql`${pastQuestion.questionId}`)} and ${pastQuestionContribution.withdrawnAt} is null order by ${pastQuestionContribution.createdAt}, ${pastQuestionContribution.id} limit 1)`;
  const newMarkScheme = sql`exists (select 1 from ${questionKeyEvidence} where ${questionKeyEvidence.questionId} = ${pastQuestion.questionId} and ${questionKeyEvidence.source} = 'mark_scheme' and ${questionKeyEvidence.withdrawnAt} is null and ${questionKeyEvidence.createdAt} > ${keyJobState.lastRunAt})`;
  const closedReport = sql`exists (select 1 from ${questionReport} where ${questionReport.questionId} in ${questionFamily(sql`${pastQuestion.questionId}`)} and ${questionReport.reason} = 'wrong_answer' and ${questionReport.status} <> 'open' and ${questionReport.reviewedAt} > ${keyJobState.lastRunAt})`;
  const fresh = sql<boolean>`(${keyJobState.questionId} is not null and ${keyJobState.lastRunAt} is not null and (${keyJobState.runs} >= ${opts.maxRuns} or ${newMarkScheme} or ${closedReport}))`.mapWith((v: unknown) => v === true || v === "t" || v === "true");
  const eligible = sql`(${keyJobState.questionId} is null
    or (${keyJobState.nextEligibleAt} <= ${nowAt} and ${keyJobState.runs} < ${opts.maxRuns})
    or (${keyJobState.runs} >= ${opts.maxRuns} and ${keyJobState.nextEligibleAt} <= ${nowAt} and (${keyJobState.lastRunAt} is null or ${keyJobState.lastRunAt} <= ${windowStart}))
    or (${keyJobState.lastRunAt} is not null and (${newMarkScheme} or ${closedReport})
        and (${keyJobState.lastOutcome} is distinct from 'budget' or ${keyJobState.nextEligibleAt} <= ${nowAt})))`;
  const rows = await db
    .select({ questionId: pastQuestion.questionId, moduleId: pastQuestion.moduleId, userId: contributor, fresh })
    .from(pastQuestion)
    .innerJoin(question, eq(question.id, pastQuestion.questionId))
    .leftJoin(keyJobState, eq(keyJobState.questionId, pastQuestion.questionId))
    .where(
      and(
        isNotNull(pastQuestion.confirmedAt),
        isNull(pastQuestion.scrubbedAt),
        isNull(pastQuestion.aliasOf),
        eq(pastQuestion.needsDiagram, false),
        inArray(question.keyStatus, ["unkeyed", "proposed"]),
        eligible,
      ),
    )
    .orderBy(sql`${keyJobState.lastRunAt} asc nulls first`, asc(pastQuestion.questionId))
    .limit(opts.limit);
  return rows.flatMap((r) => (r.userId === null ? [] : [{ questionId: r.questionId, moduleId: r.moduleId, userId: r.userId, freshWindow: r.fresh }]));
}

/** Everything a key run needs to know about one extracted item, or null when it is not one. */
export interface KeyItem {
  questionId: string;
  moduleId: string;
  domain: string;
  prompt: string;
  options: QuestionOptionJson[];
  answerType: typeof question.$inferSelect.answerType;
  language: typeof question.$inferSelect.language;
  codeInput: string | null;
  codeFiles: typeof question.$inferSelect.codeFiles;
  grading: typeof question.$inferSelect.grading;
  conceptIds: string[];
  keyStatus: KeyStatus | null;
  keyRule: string | null;
  keyClass: KeyClass;
  itemType: PastItemType;
  marks: number | null;
  number: string;
  stem: string | null;
  needsDiagram: boolean;
  confirmed: boolean;
  scrubbed: boolean;
  aliasOf: string | null;
  shared: boolean;
  updatedAt: Date;
}

export async function getKeyItem(db: Db, questionId: string): Promise<KeyItem | null> {
  const [r] = await db
    .select({ q: question, pq: pastQuestion, domain: module.domain, stem: questionStem.text, shared: sql<boolean>`coalesce(${sharedPastQuestion}, false)` })
    .from(pastQuestion)
    .innerJoin(question, eq(question.id, pastQuestion.questionId))
    .innerJoin(module, eq(module.id, pastQuestion.moduleId))
    .leftJoin(questionStem, eq(questionStem.id, pastQuestion.stemId))
    .where(eq(pastQuestion.questionId, questionId));
  if (r === undefined) return null;
  return {
    questionId,
    moduleId: r.pq.moduleId,
    domain: r.domain,
    prompt: r.q.prompt,
    options: r.q.options ?? [],
    answerType: r.q.answerType,
    language: r.q.language,
    codeInput: r.q.codeInput,
    codeFiles: r.q.codeFiles,
    grading: r.q.grading,
    conceptIds: r.q.conceptIds,
    keyStatus: r.q.keyStatus,
    keyRule: r.q.keyRule,
    keyClass: r.pq.keyClass,
    itemType: r.pq.itemType,
    marks: r.pq.marks,
    number: r.pq.number,
    stem: r.stem,
    needsDiagram: r.pq.needsDiagram,
    confirmed: r.pq.confirmedAt !== null,
    scrubbed: r.pq.scrubbedAt !== null,
    aliasOf: r.pq.aliasOf,
    shared: r.shared,
    updatedAt: r.pq.updatedAt,
  };
}

/** The earliest active contributor of an item: background work on it runs on their behalf. */
export async function firstActiveContributor(db: Db, questionId: string): Promise<string | null> {
  const [row] = await db
    .select({ userId: pastQuestionContribution.userId })
    .from(pastQuestionContribution)
    .where(and(sql`${pastQuestionContribution.questionId} in ${questionFamily(questionId)}`, isNull(pastQuestionContribution.withdrawnAt)))
    .orderBy(asc(pastQuestionContribution.createdAt), asc(pastQuestionContribution.id))
    .limit(1);
  return row?.userId ?? null;
}

/**
 * Up to `limit` passages of one student's own ready notes in a module that are mapped to any of the concepts, in file
 * order. Only that student's rows are read; the text is untrusted and goes to a model only through `fenceNotes`.
 */
export async function listConceptNotePassages(db: Db, input: { userId: string; moduleId: string; conceptIds: readonly string[]; limit: number }): Promise<{ fileName: string; text: string }[]> {
  if (input.conceptIds.length === 0 || input.limit <= 0) return [];
  const mapped = sql`exists (select 1 from ${materialChunkConcept} where ${materialChunkConcept.chunkId} = ${materialChunk.id} and ${materialChunkConcept.userId} = ${input.userId} and ${inArray(materialChunkConcept.conceptId, [...input.conceptIds])})`;
  return db
    .select({ fileName: materialUpload.fileName, text: materialChunk.text })
    .from(materialChunk)
    .innerJoin(materialUpload, eq(materialUpload.id, materialChunk.uploadId))
    .where(
      and(
        eq(materialChunk.userId, input.userId),
        eq(materialUpload.userId, input.userId),
        eq(materialChunk.moduleId, input.moduleId),
        eq(materialUpload.kind, "notes"),
        eq(materialUpload.status, "ready"),
        mapped,
      ),
    )
    .orderBy(asc(materialUpload.createdAt), asc(materialChunk.uploadId), asc(materialChunk.position))
    .limit(input.limit);
}

// ---------- past papers and mark-scheme links (D-22) ----------

export interface OwnPaper {
  id: string;
  moduleId: string;
  label: string | null;
  year: number | null;
  session: string | null;
  status: typeof pastPaper.$inferSelect.status;
  uploadId: string;
}

/** The student's own past papers in a module, newest first. */
export async function listOwnPapers(db: Db, userId: string, moduleId: string): Promise<OwnPaper[]> {
  return db
    .select({ id: pastPaper.id, moduleId: pastPaper.moduleId, label: pastPaper.label, year: pastPaper.year, session: pastPaper.session, status: pastPaper.status, uploadId: pastPaper.uploadId })
    .from(pastPaper)
    .where(and(eq(pastPaper.userId, userId), eq(pastPaper.moduleId, moduleId)))
    .orderBy(sql`${pastPaper.createdAt} desc`, asc(pastPaper.id));
}

export async function getOwnPaper(db: Db, userId: string, paperId: string): Promise<OwnPaper | null> {
  const [row] = await db
    .select({ id: pastPaper.id, moduleId: pastPaper.moduleId, label: pastPaper.label, year: pastPaper.year, session: pastPaper.session, status: pastPaper.status, uploadId: pastPaper.uploadId })
    .from(pastPaper)
    .where(and(eq(pastPaper.id, paperId), eq(pastPaper.userId, userId)));
  return row ?? null;
}

export interface KeyPaperItem {
  questionId: string;
  /** The item's number as stored on the student's contribution (normalised by extraction). */
  number: string;
  answerType: typeof question.$inferSelect.answerType;
  options: QuestionOptionJson[];
  keyClass: KeyClass;
  marks: number | null;
}

/**
 * The confirmed, unscrubbed items the student holds from one of their papers, for mark-scheme matching. An item merged
 * into an earlier one (D-21) is given as the row it was merged into, because that row's evidence is what counts.
 */
export async function listKeyPaperItems(db: Db, userId: string, paperId: string): Promise<KeyPaperItem[]> {
  const rows = await db
    .select({
      questionId: pastQuestionContribution.questionId,
      aliasOf: pastQuestion.aliasOf,
      number: pastQuestionContribution.number,
      answerType: question.answerType,
      options: question.options,
      keyClass: pastQuestion.keyClass,
      marks: pastQuestion.marks,
    })
    .from(pastQuestionContribution)
    .innerJoin(pastQuestion, eq(pastQuestion.questionId, pastQuestionContribution.questionId))
    .innerJoin(question, eq(question.id, pastQuestionContribution.questionId))
    .where(
      and(
        eq(pastQuestionContribution.userId, userId),
        eq(pastQuestionContribution.paperId, paperId),
        isNull(pastQuestionContribution.withdrawnAt),
        isNotNull(pastQuestion.confirmedAt),
        isNull(pastQuestion.scrubbedAt),
      ),
    )
    .orderBy(asc(pastQuestionContribution.number), asc(pastQuestionContribution.questionId));
  return rows.map(({ aliasOf, ...r }) => ({ ...r, questionId: aliasOf ?? r.questionId, options: r.options ?? [] }));
}

export type MarkSchemeLinkRow = typeof markSchemeLink.$inferSelect;

/** Links (or re-links) a mark-scheme upload to a paper; the link starts `pending` until the scheme is matched. */
export async function upsertMarkSchemeLink(db: Db, input: { uploadId: string; paperId: string; userId: string }, now: Date): Promise<void> {
  await db
    .insert(markSchemeLink)
    .values({ ...input, status: "pending", matched: 0, unmatched: [], createdAt: now })
    .onConflictDoUpdate({ target: markSchemeLink.uploadId, set: { paperId: input.paperId, status: "pending", matched: 0, unmatched: [], createdAt: now } });
}

export async function getMarkSchemeLink(db: Db, uploadId: string): Promise<MarkSchemeLinkRow | null> {
  const [row] = await db.select().from(markSchemeLink).where(eq(markSchemeLink.uploadId, uploadId));
  return row ?? null;
}

export async function finishMarkSchemeLink(
  db: Db, uploadId: string, input: { status: Exclude<MarkSchemeLinkStatus, "pending">; matched: number; unmatched: readonly string[] },
  expected?: Pick<MarkSchemeLinkRow, "paperId" | "createdAt">,
): Promise<void> {
  await db
    .update(markSchemeLink)
    .set({ status: input.status, matched: input.matched, unmatched: [...input.unmatched] })
    .where(and(eq(markSchemeLink.uploadId, uploadId), expected === undefined ? undefined : and(
      eq(markSchemeLink.paperId, expected.paperId), eq(markSchemeLink.createdAt, expected.createdAt),
    )));
}

export interface MarkSchemeUpload {
  uploadId: string;
  fileName: string;
  status: typeof materialUpload.$inferSelect.status;
  link: MarkSchemeLinkRow | null;
}

/** The student's mark-scheme uploads in a module with their links, newest first. */
export async function listMarkSchemeUploads(db: Db, userId: string, moduleId: string): Promise<MarkSchemeUpload[]> {
  const rows = await db
    .select({ uploadId: materialUpload.id, fileName: materialUpload.fileName, status: materialUpload.status, link: markSchemeLink })
    .from(materialUpload)
    .leftJoin(markSchemeLink, eq(markSchemeLink.uploadId, materialUpload.id))
    .where(and(eq(materialUpload.userId, userId), eq(materialUpload.moduleId, moduleId), eq(materialUpload.kind, "mark_scheme")))
    .orderBy(sql`${materialUpload.createdAt} desc`, asc(materialUpload.id));
  return rows;
}

/** Pending links whose upload is ready and whose paper is now confirmed: the sweep enqueues their matching. */
export async function listReadyPendingLinks(db: Db, limit: number): Promise<{ uploadId: string; userId: string; paperId: string }[]> {
  return db
    .select({ uploadId: markSchemeLink.uploadId, userId: markSchemeLink.userId, paperId: markSchemeLink.paperId })
    .from(markSchemeLink)
    .innerJoin(materialUpload, eq(materialUpload.id, markSchemeLink.uploadId))
    .innerJoin(pastPaper, eq(pastPaper.id, markSchemeLink.paperId))
    .where(and(eq(markSchemeLink.status, "pending"), eq(materialUpload.status, "ready"), eq(pastPaper.status, "confirmed")))
    .orderBy(asc(markSchemeLink.createdAt))
    .limit(limit);
}
