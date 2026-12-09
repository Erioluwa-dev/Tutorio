import { getLatestJob, getLiveJob, getThinkingLevel, oldestCourseGenerationSince, reserveCourseGeneration, type Db, type ModuleRow } from "@tutorio/db";
import { DEFAULT_GENERATION_LIMITS, type GenerationLimits } from "../generation";
import type { JobContext } from "../jobs/runner";
import { JOB_BUILD_MAP } from "./env";
import { mapRefusal, type MapRefusal } from "./jobs";

const HOUR_MS = 60 * 60_000;
const DAY_MS = 24 * HOUR_MS;

export interface MapBuildOptions {
  db: Db;
  now: () => Date;
  generation?: Partial<GenerationLimits>;
}

export type MapBuildOutcome =
  | { kind: "queued"; jobId: string }
  | { kind: "live"; jobId: string }
  | { kind: "refused"; refusal: MapRefusal }
  | { kind: "retry_later"; resetsAt: string }
  | { kind: "limit"; resetsAt: string | null };

/**
 * Asks for a module's map to be built: one live build per module, refused modules stay refused, a failed build waits
 * an hour, and one course-generation attempt is reserved before any model work. The caller has checked there is no map.
 */
export async function queueMapBuild(
  opts: MapBuildOptions,
  jobs: Pick<JobContext, "enqueue">,
  mod: ModuleRow,
  userId: string,
): Promise<MapBuildOutcome> {
  const { db, now } = opts;
  const live = await getLiveJob(db, JOB_BUILD_MAP, mod.id);
  if (live !== null) return { kind: "live", jobId: live.id };
  const refusal = await mapRefusal(opts, mod, userId);
  if (refusal !== null) return { kind: "refused", refusal };
  const last = await getLatestJob(db, JOB_BUILD_MAP, mod.id);
  if (last?.status === "failed") {
    const retryAt = new Date(last.updatedAt.getTime() + HOUR_MS);
    if (retryAt.getTime() > now().getTime()) return { kind: "retry_later", resetsAt: retryAt.toISOString() };
  }
  const limit = opts.generation?.perUserPerDay ?? DEFAULT_GENERATION_LIMITS.perUserPerDay;
  const since = new Date(now().getTime() - DAY_MS);
  if (!(await reserveCourseGeneration(db, userId, since, limit, now()))) {
    const oldest = await oldestCourseGenerationSince(db, userId, since);
    return { kind: "limit", resetsAt: oldest === null ? null : new Date(oldest.getTime() + DAY_MS).toISOString() };
  }
  const queued = await jobs.enqueue({ kind: JOB_BUILD_MAP, dedupeKey: mod.id, payload: { moduleId: mod.id, thinkingLevel: await getThinkingLevel(db, userId) }, userId, maxAttempts: 1 });
  return { kind: "queued", jobId: queued.id };
}
