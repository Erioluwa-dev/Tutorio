import type { ModuleSheetContent } from "@tutorio/core";
import { getClassDrop, getDropSheet, getLiveJob, getThinkingLevel } from "@tutorio/db";
import { fail, ok } from "../env";
import type { JobContext } from "../jobs/runner";
import { moduleEnv, type ModuleEnvOptions } from "../modules/env";
import { sheetMarkdown } from "../notes/sheets";
import type { Result } from "../types";
import { JOB_DROP_NOTES } from "./jobs";
import { prepareDropNotes } from "./notes";

export interface DropNotesView {
  sheet: { id: string; content: ModuleSheetContent; updatedAt: string };
  /** The drop, what it covers or its material changed since these notes were written. */
  stale: boolean;
}

/** Class notes for one drop (CD-007). Every read starts from the student's own drop, so another student's id is "not found". */
export function createDropNotesService(opts: ModuleEnvOptions & { jobs: Pick<JobContext, "enqueue"> }) {
  const { db } = moduleEnv(opts);

  async function get(userId: string, dropId: string): Promise<Result<DropNotesView | null>> {
    const drop = await getClassDrop(db, userId, dropId);
    if (drop === null) return fail("not_found", "class not found");
    const row = await getDropSheet(db, userId, drop.moduleId, dropId);
    if (row === null) return ok(null);
    const prepared = await prepareDropNotes(db, userId, drop);
    return ok({
      sheet: { id: row.id, content: row.content, updatedAt: row.updatedAt.toISOString() },
      stale: prepared === null || prepared.hash !== row.groundedHash,
    });
  }

  /** Starts (or joins) the notes job. Nothing runs before the drop has been analysed: its topics are what the notes cover. */
  async function request(userId: string, dropId: string): Promise<Result<{ jobId: string }>> {
    const drop = await getClassDrop(db, userId, dropId);
    if (drop === null) return fail("not_found", "class not found");
    if (drop.analysedAt === null) return fail("invalid_input", "this class has not been analysed yet");
    const live = await getLiveJob(db, JOB_DROP_NOTES, dropId);
    if (live !== null) return ok({ jobId: live.id });
    const thinkingLevel = await getThinkingLevel(db, userId);
    const queued = await opts.jobs.enqueue({ kind: JOB_DROP_NOTES, dedupeKey: dropId, payload: { dropId, thinkingLevel }, userId });
    return ok({ jobId: queued.id });
  }

  async function exportMarkdown(userId: string, dropId: string): Promise<Result<{ title: string; markdown: string }>> {
    const result = await get(userId, dropId);
    if (!result.ok) return result;
    if (result.value === null) return fail("not_found", "no notes for this class yet");
    const { content } = result.value.sheet;
    return ok({ title: content.title, markdown: sheetMarkdown(content) });
  }

  return { request, get, exportMarkdown };
}

export type DropNotesService = ReturnType<typeof createDropNotesService>;
