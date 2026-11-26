import { finishMarkSchemeLink, getKeyJobState, getMarkSchemeLink, listKeyCandidates, listReadyPendingLinks, makeKeysEligible, withdrawKeyEvidence } from "@tutorio/db";
import { backoffFor, type JobHandler, type JobSweep } from "../jobs/runner";
import type { MaterialKindHandler } from "../materials/handlers";
import { matchMarkScheme } from "./mark-scheme";
import { JOB_KEYS_MARK_SCHEME, JOB_KEYS_RESOLVE, KEYS_SWEEP, keyLimits, resolveQuestionKey, type KeyDeps } from "./pipeline";

/** Job handlers for key resolution and mark-scheme matching (C-2). */
export function createKeyJobHandlers(deps: KeyDeps): Record<string, JobHandler> {
  const resolve: JobHandler = async (job) => {
    const questionId = typeof job.payload["questionId"] === "string" ? job.payload["questionId"] : "";
    if (questionId === "") return { ok: false, code: "not_found", retry: false };
    const r = await resolveQuestionKey(deps, questionId);
    const state = await getKeyJobState(deps.db, questionId);
    // A failed run is retried with backoff while the window has runs left; after that the item waits (key_job_state).
    if (r.outcome === "done" && state?.lastOutcome === "failed" && state.runs < keyLimits(deps).runsPerWindow) {
      return { ok: false, code: "key_run_failed", retry: true, retryInMs: backoffFor(state.runs) };
    }
    return { ok: true, result: { outcome: r.outcome, calls: r.calls, evidence: r.evidence } };
  };

  const markScheme: JobHandler = async (job) => {
    const uploadId = typeof job.payload["uploadId"] === "string" ? job.payload["uploadId"] : "";
    const m = await matchMarkScheme(deps, uploadId);
    switch (m.status) {
      case "matched":
        return { ok: true, result: { matched: m.matched, unmatched: m.unmatched.length } };
      case "waiting":
        return { ok: true, result: { waiting: true } };
      case "not_found":
        return { ok: false, code: "not_found", retry: false };
      case "too_long":
        return { ok: false, code: "too_long_for_extraction", retry: false };
      case "failed": {
        // The link stays pending while attempts remain; the last failed attempt marks it failed.
        if (job.attempts >= job.maxAttempts) {
          await finishMarkSchemeLink(deps.db, uploadId, { status: "failed", matched: 0, unmatched: [] }, m.link);
        }
        return { ok: false, code: m.reason, retry: true, ...(m.reason === "budget" && { retryInMs: msToNextUtcDay(deps.now()) }) };
      }
    }
  };

  return { [JOB_KEYS_RESOLVE]: resolve, [JOB_KEYS_MARK_SCHEME]: markScheme };
}

const msToNextUtcDay = (now: Date): number => Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1) - now.getTime();

/**
 * Every 10 minutes: enqueue `keys.resolve` for eligible items (acceptance 2), starting a fresh window where one is due,
 * and the matching of pending mark-scheme links whose paper has since been confirmed.
 */
export function createKeySweep(deps: Pick<KeyDeps, "limits">): JobSweep {
  const limits = keyLimits(deps);
  return {
    name: KEYS_SWEEP,
    everyMs: limits.sweepEveryMs,
    async run(ctx) {
      const now = ctx.now();
      const candidates = await listKeyCandidates(ctx.db, { now, maxRuns: limits.runsPerWindow, windowMs: limits.windowMs, limit: limits.sweepBatch });
      await makeKeysEligible(
        ctx.db,
        candidates.filter((c) => c.freshWindow).map((c) => c.questionId),
        now,
      );
      let created = 0;
      for (const c of candidates) {
        const r = await ctx.enqueue({ kind: JOB_KEYS_RESOLVE, dedupeKey: c.questionId, payload: { questionId: c.questionId }, userId: c.userId });
        if (r.created) created++;
      }
      for (const l of await listReadyPendingLinks(ctx.db, limits.sweepBatch)) {
        const r = await ctx.enqueue({ kind: JOB_KEYS_MARK_SCHEME, dedupeKey: l.uploadId, payload: { uploadId: l.uploadId }, userId: l.userId });
        if (r.created) created++;
      }
      return created;
    },
  };
}

/**
 * C-3 handler for `mark_scheme` uploads: a link chosen before the upload was ready is matched once it is; deleting the
 * upload withdraws every piece of evidence it gave (the link row goes with the upload).
 */
export function createMarkSchemeHandler(deps: KeyDeps): MaterialKindHandler {
  return {
    kinds: ["mark_scheme"],
    async onReady(upload) {
      try {
        const link = await getMarkSchemeLink(deps.db, upload.upload.id);
        if (link?.status === "pending") {
          await deps.jobs.enqueue({ kind: JOB_KEYS_MARK_SCHEME, dedupeKey: upload.upload.id, payload: { uploadId: upload.upload.id }, userId: upload.userId });
        }
      } catch {
        // The sweep picks pending links up later.
      }
    },
    async onDelete({ uploadId }) {
      await withdrawKeyEvidence(deps.db, { uploadId }, deps.now());
    },
  };
}
