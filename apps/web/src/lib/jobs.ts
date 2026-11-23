/**
 * Registry of background job handlers and sweeps (contract C-2 in docs/14_PHASE_3G_BUILD_PLAN.md).
 * Each task registers with one line. Types are narrowed once E-004 defines the job queue.
 */
export const jobHandlers: Record<string, unknown> = {};
export const jobSweeps: unknown[] = [];
