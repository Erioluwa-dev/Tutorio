import { countsAsEvidence, correctionEvent, gradeAnswer, keyCountsForMastery, legacyKeyClass, nextReviewAt, replayMastery, type AttemptOutcome } from "@tutorio/core";
import { eq } from "drizzle-orm";
import {
  applyAttemptRegradeTx, applyMasteryCorrectionTx, checkpointAndContinueJobTx, getMasteryRecord,
  concept, getQuestionNoticeLabel, getQuestionRegradeState, getRegradeQuestion, listAttemptsForRegrade, listMasteryAttempts,
  hasTaughtSession, listMasteryEvents, listQuestionAttemptGroups, listQuestionAttemptIds, listRegradeAuditAttemptIds, listRegradeTargets, lockKeyQuestionRowsTx,
  lockJobLease, lockMasteryRecordsTx, lockPastQuestionModule, saveQuestionRegradeState, toCoreQuestion, upsertStudentNotice, type Db,
} from "@tutorio/db";
import type { JobContext, JobHandler, JobSweep } from "../jobs/runner";
import { DONT_KNOW_RESPONSE, gradeFreeText } from "../content";
import type { Env, Spend } from "../env";

export const JOB_KEYS_REGRADE = "keys.regrade";
export const REGRADE_SWEEP = "keys.regrade.sweep";
export const REGRADE_BATCH = 100;
export const REGRADE_EVALUATOR_CALLS = 100;
const CONTINUE_DELAY_MS = 60_000;

export interface RegradeDeps { db: Db; env: Env }

const stateLabel = (state: string): string => ({
  UNKNOWN: "Not started", INTRODUCED: "Introduced", DEVELOPING: "Developing",
  PROFICIENT: "Proficient", MASTERED: "Mastered", REGRESSED: "Needs review",
}[state] ?? "Progress");
const isOutcome = (v: unknown): v is AttemptOutcome =>
  v === "correct" || v === "partially_correct" || v === "incorrect" || v === "insufficient_evidence";

async function gradeRow(
  deps: RegradeDeps, q: NonNullable<Awaited<ReturnType<typeof getRegradeQuestion>>>,
  row: Awaited<ReturnType<typeof listAttemptsForRegrade>>[number], spend: Spend,
): Promise<AttemptOutcome> {
  if (row.response === DONT_KNOW_RESPONSE) return "insufficient_evidence";
  const coreQuestion = toCoreQuestion(q, q.keyClass === null ? {} : { keyClass: q.keyClass });
  if ((q.keyClass ?? legacyKeyClass(q.answerType)) === "open" || q.answerType === "free_text") {
    const result = await gradeFreeText(deps.env, { userId: row.userId, sessionId: null, budgetExceeded: false, spend },
      coreQuestion, row.response, row.mode === "mock" ? "exam" : "learning", { recordOutput: false });
    if (result.outcome === "insufficient_evidence") throw new Error("evaluator_unjudgeable");
    return result.outcome;
  }
  const result = await gradeAnswer(coreQuestion, row.response, { mathChecker: deps.env.mathChecker ?? null, codeExecutor: deps.env.codeRunner });
  if (result.kind !== "graded" || !isOutcome(result.outcome)) throw new Error("grader_unavailable");
  return result.outcome;
}

const nextPayload = (job: { payload: Record<string, unknown> }, questionId: string, keyVersion: number, afterId: string | null, retired: boolean) =>
  ({ ...job.payload, questionId, keyVersion, afterId, retired });

export function createRegradeHandler(deps: RegradeDeps): JobHandler {
  return async (job, ctx) => {
    const questionId = typeof job.payload["questionId"] === "string" ? job.payload["questionId"] : "";
    if (!questionId) return { ok: false, code: "invalid_payload", retry: false };
    const q = await getRegradeQuestion(deps.db, questionId);
    if (!q) return { ok: true, result: { missing: true } };
    const state = await getQuestionRegradeState(deps.db, questionId);
    if (state !== null && state.regradedVersion >= q.keyVersion && state.voided === q.retired) return { ok: true, result: { already: true } };
    let version = typeof job.payload["keyVersion"] === "number" ? job.payload["keyVersion"] : q.keyVersion;
    let afterId = typeof job.payload["afterId"] === "string" ? job.payload["afterId"] : null;
    const pinnedRetired = typeof job.payload["retired"] === "boolean" ? job.payload["retired"] : q.retired;
    if (version !== q.keyVersion || pinnedRetired !== q.retired) { version = q.keyVersion; afterId = null; }
    const retired = q.retired;
    const rows = await listAttemptsForRegrade(deps.db, questionId, afterId, REGRADE_BATCH);
    if (!rows.length) return finalizeQuestion(deps, job, ctx, questionId, version, retired);

    const updates: { id: string; from: AttemptOutcome; to: AttemptOutcome | null; reason: "key_changed" | "retired" }[] = [];
    const spend: Spend = { calls: 0, tokens: 0, maxCalls: REGRADE_EVALUATOR_CALLS, maxTokens: 500_000 };
    const canGrade = q.keyStatus === "verified" || q.keyStatus === "proposed" ||
      (q.keyStatus === null && (q.expectedAnswer !== null || q.rubric !== null));
    let processed = 0;
    try {
      for (const row of rows) {
        const open = (q.keyClass ?? legacyKeyClass(q.answerType)) === "open" || q.answerType === "free_text";
        if (!retired && canGrade && open && spend.calls > REGRADE_EVALUATOR_CALLS - 2) break;
        if (!retired && canGrade && (ctx.remainingBudgetMs?.() ?? Number.POSITIVE_INFINITY) < 1_000) break;
        if (retired) updates.push({ id: row.id, from: row.effectiveOutcome, to: null, reason: "retired" });
        else if (canGrade) {
          const to = await gradeRow(deps, q, row, spend);
          if (to !== row.effectiveOutcome) updates.push({ id: row.id, from: row.effectiveOutcome, to, reason: "key_changed" });
        }
        processed += 1;
      }
    } catch {
      return { ok: false, code: "regrade_failed", retry: true };
    }
    if (!processed) {
      const now = ctx.now();
      const saved = await deps.db.transaction(async (tx) => {
        if (!(await lockJobLease(tx, job, now))) return false;
        return checkpointAndContinueJobTx(tx, job, nextPayload(job, questionId, version, afterId, retired), now, CONTINUE_DELAY_MS);
      });
      return saved ? { ok: true, continueAfterMs: 0 } : { ok: false, code: "stale_lease", retry: true };
    }
    const nextId = rows[processed - 1]?.id ?? afterId;
    const now = ctx.now();
    const checkpoint = await deps.db.transaction(async (tx) => {
      if (!(await lockJobLease(tx, job, now))) return { saved: false, stale: false, delay: 0 };
      await lockPastQuestionModule(tx, questionId);
      await lockKeyQuestionRowsTx(tx, [questionId]);
      const live = await getRegradeQuestion(tx, questionId);
      if (!live) return { saved: false, stale: false, delay: 0 };
      if (live.keyVersion !== version || live.retired !== retired) {
        const saved = await checkpointAndContinueJobTx(tx, job, nextPayload(job, questionId, live.keyVersion, null, live.retired), now, 0);
        return { saved, stale: true, delay: 0 };
      }
      for (const item of updates) await applyAttemptRegradeTx(tx, {
        attemptId: item.id, to: item.to,
        keyVersion: version, reason: item.reason, now,
      });
      const delay = rows.length < REGRADE_BATCH && processed === rows.length ? 0 : CONTINUE_DELAY_MS;
      const saved = await checkpointAndContinueJobTx(tx, job, nextPayload(job, questionId, version, nextId, retired), now, delay);
      if (!saved) throw new Error("job_lease_lost_before_checkpoint");
      return { saved, stale: false, delay };
    });
    if (!checkpoint.saved) return { ok: false, code: "stale_lease", retry: true };
    return { ok: true, continueAfterMs: checkpoint.stale ? 0 : checkpoint.delay, result: { processed, evaluatorCalls: spend.calls } };
  };
}

async function finalizeQuestion(
  deps: RegradeDeps, job: Parameters<JobHandler>[0], ctx: JobContext, questionId: string, version: number, retired: boolean,
): Promise<Awaited<ReturnType<JobHandler>>> {
  const now = ctx.now();
  const result = await deps.db.transaction(async (tx) => {
    if (!(await lockJobLease(tx, job, now))) return { stale: true as const, saved: false };
    await lockPastQuestionModule(tx, questionId);
    await lockKeyQuestionRowsTx(tx, [questionId]);
    const live = await getRegradeQuestion(tx, questionId);
    if (!live) return { missing: true as const };
    const previous = await getQuestionRegradeState(tx, questionId);
    if (previous !== null && previous.regradedVersion >= live.keyVersion && previous.voided === live.retired) return { already: true as const };
    if (live.keyVersion !== version || live.retired !== retired) {
      const saved = await checkpointAndContinueJobTx(tx, job, nextPayload(job, questionId, live.keyVersion, null, live.retired), now, 0);
      return { stale: true as const, saved };
    }
    const groups = await listQuestionAttemptGroups(tx, questionId);
    const questionLabel = await getQuestionNoticeLabel(tx, questionId);
    const notices = new Map<string, { changed: boolean; concepts: { name: string; from: string; to: string }[] }>();
    for (const group of groups) {
      await lockMasteryRecordsTx(tx, group.userId, [group.conceptId]);
      const current = (await getMasteryRecord(tx, group.userId, group.conceptId))?.state ?? "UNKNOWN";
      const attempts = await listMasteryAttempts(tx, group.userId, group.conceptId);
      const history = await listMasteryEvents(tx, group.userId, group.conceptId);
      const taught = history.some((event) => event.rule === "introduced.taught_or_attempted" && event.evidenceAttemptIds.length === 0) ||
        await hasTaughtSession(tx, group.userId, group.conceptId);
      const replayed = replayMastery(attempts, taught);
      const allIds = await listQuestionAttemptIds(tx, questionId, group.userId, group.conceptId);
      const auditedIds = await listRegradeAuditAttemptIds(tx, questionId, group.userId, group.conceptId, version);
      // Non-counting current keys affect every historical attempt in the group; otherwise the version's append-only
      // outcome audit is the precise evidence list, with all group attempts as the eligibility-only fallback.
      const ids = retired || !keyCountsForMastery(live.keyStatus, live.keyClass) || auditedIds.length === 0 ? allIds : auditedIds;
      const event = correctionEvent(current, replayed, retired ? "question_retired" : "key_corrected", ids);
      const due = nextReviewAt(replayed.state, attempts);
      const applied = await applyMasteryCorrectionTx(tx, { userId: group.userId, conceptId: group.conceptId,
        state: replayed.state, event, evidenceCount: attempts.filter(countsAsEvidence).length,
        nextReviewAt: due === null ? null : new Date(due), now });
      if (!applied) throw new Error("mastery_changed_during_replay");
      const [conceptRow] = await tx.select({ name: concept.name }).from(concept).where(eq(concept.id, group.conceptId));
      const notice = notices.get(group.userId) ?? { changed: false, concepts: [] };
      notice.changed ||= event !== null;
      notice.concepts.push({ name: conceptRow?.name ?? "Topic", from: stateLabel(current), to: stateLabel(replayed.state) });
      notices.set(group.userId, notice);
    }
    for (const [userId, notice] of notices) await upsertStudentNotice(tx, {
      userId, questionId, kind: retired ? "question_retired" : "key_corrected",
      payload: { question: questionLabel, changed: notice.changed, concepts: notice.concepts },
      version: retired ? String(version) + ":retired" : version, now,
    });
    await saveQuestionRegradeState(tx, { questionId, regradedVersion: version, voided: retired, now });
    return { complete: true as const, groups: groups.length };
  });
  if ("stale" in result) return result.saved ? { ok: true, continueAfterMs: 0 } : { ok: false, code: "stale_lease", retry: true };
  if ("already" in result) return { ok: true, result: { already: true } };
  return { ok: true, result: { complete: true, groups: result.groups } };
}

export function createRegradeSweep(deps: Pick<RegradeDeps, "db">, opts: { everyMs?: number; batch?: number } = {}): JobSweep {
  return {
    name: REGRADE_SWEEP, everyMs: opts.everyMs ?? 60_000,
    async run(ctx) {
      const targets = await listRegradeTargets(deps.db, opts.batch ?? 100);
      let enqueued = 0;
      for (const target of targets) {
        const out = await ctx.enqueue({ kind: JOB_KEYS_REGRADE, dedupeKey: target.questionId,
          payload: { questionId: target.questionId, keyVersion: target.keyVersion, afterId: null, retired: target.retired } });
        if (out.created) enqueued += 1;
      }
      return enqueued;
    },
  };
}

export function createRegradeJobHandlers(deps: RegradeDeps): Record<string, JobHandler> {
  return { [JOB_KEYS_REGRADE]: createRegradeHandler(deps) };
}
