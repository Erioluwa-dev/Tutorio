import { JOB_BUILD_MAP, JOB_GENERATE_CONCEPT, JOB_MAP_CHUNKS, type JobHandler, type JobSweep } from "@tutorio/learning";
import { getModuleJobs } from "./server";

/**
 * Registry of background job handlers and sweeps (contract C-2 in docs/14_PHASE_3G_BUILD_PLAN.md).
 * Each task registers with one line. A handler looks its service up when it runs, so this file loads without a database.
 */
export const jobHandlers: Record<string, JobHandler> = {
  [JOB_BUILD_MAP]: (job, ctx) => lazy(getModuleJobs, JOB_BUILD_MAP)(job, ctx),
  [JOB_GENERATE_CONCEPT]: (job, ctx) => lazy(getModuleJobs, JOB_GENERATE_CONCEPT)(job, ctx),
  [JOB_MAP_CHUNKS]: (job, ctx) => lazy(getModuleJobs, JOB_MAP_CHUNKS)(job, ctx),
};
export const jobSweeps: JobSweep[] = [];

/** One handler of a lazily created set, or a non-retried failure when the set has none for the kind. */
function lazy(handlers: () => Readonly<Record<string, JobHandler>>, kind: string): JobHandler {
  return (job, ctx) => {
    const handler = handlers()[kind];
    return handler === undefined ? Promise.resolve({ ok: false, code: "no_handler", retry: false }) : handler(job, ctx);
  };
}
