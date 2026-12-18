import { enqueueJob, getMaterialUpload, type Db } from "@tutorio/db";
import { JOB_BUILD_STUDY_PACK } from "@tutorio/learning";
import type { Outcome } from "./learning-actions";

/**
 * Queues `study_pack.build` (notes, a practice quiz and flashcards) for one of the student's ready uploads. The user id
 * comes from the session and `getMaterialUpload` only finds that user's file, so another student's upload reads as
 * missing. A second press while a pack is queued returns the same job.
 */
export async function makeStudyPackFlow(db: Db, userId: string, uploadId: string, now: Date): Promise<Outcome<{ jobId: string }>> {
  const upload = await getMaterialUpload(db, userId, uploadId);
  if (upload?.status !== "ready") return { ok: false, message: "This file isn't ready for a study pack yet." };
  const { id } = await enqueueJob(db, { kind: JOB_BUILD_STUDY_PACK, userId, dedupeKey: `study_pack:${userId}:${uploadId}`, payload: { uploadId } }, now);
  return { ok: true, value: { jobId: id } };
}
