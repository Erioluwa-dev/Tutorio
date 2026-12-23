import { AWAITING_MAP_SWEEP_MS, JOB_BUILD_COURSE, JOB_BUILD_FLASHCARDS, JOB_BUILD_MAP, JOB_BUILD_STUDY_PACK, JOB_DROP_ANALYSE, JOB_DROP_NOTES, JOB_EXTRACT_PAPER, JOB_GENERATE_CONCEPT, JOB_KEYS_MARK_SCHEME, JOB_KEYS_REGRADE, JOB_KEYS_RESOLVE, JOB_LINK_MODULES, JOB_MAP_CHUNKS, REGRADE_SWEEP, createKeySweep, moduleLinkSweep, type JobHandler, type JobSweep } from "@tutorio/learning";
import { getCourseJobHandlers, getDropJobs, getFlashcardJobs, getKeyJobs, getMocks, getModuleJobs, getPastPaperJobs, getPastPaperSweep, getRegradeJobs, getRegradeSweep, getStudyPackJobs } from "./server";

/**
 * Registry of background job handlers and sweeps (contract C-2 in docs/14_PHASE_3G_BUILD_PLAN.md).
 * Each task registers with one line. A handler looks its service up when it runs, so this file loads without a database.
 */
export const jobHandlers: Record<string, JobHandler> = {
  [JOB_BUILD_COURSE]: (job, ctx) => lazy(getCourseJobHandlers, JOB_BUILD_COURSE)(job, ctx),
  [JOB_BUILD_MAP]: (job, ctx) => lazy(getModuleJobs, JOB_BUILD_MAP)(job, ctx),
  [JOB_GENERATE_CONCEPT]: (job, ctx) => lazy(getModuleJobs, JOB_GENERATE_CONCEPT)(job, ctx),
  [JOB_MAP_CHUNKS]: (job, ctx) => lazy(getModuleJobs, JOB_MAP_CHUNKS)(job, ctx),
  [JOB_DROP_ANALYSE]: (job, ctx) => lazy(getDropJobs, JOB_DROP_ANALYSE)(job, ctx),
  [JOB_DROP_NOTES]: (job, ctx) => lazy(getDropJobs, JOB_DROP_NOTES)(job, ctx),
  [JOB_EXTRACT_PAPER]: (job, ctx) => lazy(getPastPaperJobs, JOB_EXTRACT_PAPER)(job, ctx),
  [JOB_KEYS_RESOLVE]: (job, ctx) => lazy(getKeyJobs, JOB_KEYS_RESOLVE)(job, ctx),
  [JOB_KEYS_MARK_SCHEME]: (job, ctx) => lazy(getKeyJobs, JOB_KEYS_MARK_SCHEME)(job, ctx),
  [JOB_KEYS_REGRADE]: (job, ctx) => lazy(getRegradeJobs, JOB_KEYS_REGRADE)(job, ctx),
  [JOB_LINK_MODULES]: (job, ctx) => lazy(getModuleJobs, JOB_LINK_MODULES)(job, ctx),
  [JOB_BUILD_FLASHCARDS]: (job, ctx) => lazy(getFlashcardJobs, JOB_BUILD_FLASHCARDS)(job, ctx),
  [JOB_BUILD_STUDY_PACK]: (job, ctx) => lazy(getStudyPackJobs, JOB_BUILD_STUDY_PACK)(job, ctx),
};
export const jobSweeps: JobSweep[] = [
  { name: "past_paper.awaiting_map", everyMs: AWAITING_MAP_SWEEP_MS, run: (ctx) => getPastPaperSweep().run(ctx) },
  createKeySweep({}),
  { name: REGRADE_SWEEP, everyMs: 60_000, run: (ctx) => getRegradeSweep().run(ctx) },
  moduleLinkSweep,
  { name:"mock.deadline", everyMs:30_000, run:(ctx)=>getMocks().sweep(ctx.now()) },
];

/** One handler of a lazily created set, or a non-retried failure when the set has none for the kind. */
function lazy(handlers: () => Readonly<Record<string, JobHandler>>, kind: string): JobHandler {
  return (job, ctx) => {
    const handler = handlers()[kind];
    return handler === undefined ? Promise.resolve({ ok: false, code: "no_handler", retry: false }) : handler(job, ctx);
  };
}
