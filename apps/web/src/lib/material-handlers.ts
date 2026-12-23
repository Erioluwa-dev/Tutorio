import type { MaterialKindHandler } from "@tutorio/learning";
import { after } from "next/server";
import { getAssignmentUploadHandler, getJobRunner, getKeyMarkSchemeHandler, getPastPaperUploadHandler, getTimetableHandler } from "./server";

/**
 * Registry of per-kind upload handlers (contract C-3 in docs/14_PHASE_3G_BUILD_PLAN.md).
 * Each task adds its handler with one line. Handlers look their service up when they run, so this file loads without a database.
 */

/** Runs due jobs right after the response, so extraction does not wait for the next cron tick; the cron is the fallback. */
export function kickJobs(): void {
  try {
    after(async () => {
      await getJobRunner().tick({ limit: 5, budgetMs: 50_000 });
    });
  } catch {
    // Outside a request scope there is nothing to defer to.
  }
}

const pastPapers: MaterialKindHandler = {
  kinds: ["past_paper"],
  async onReady(upload) {
    await getPastPaperUploadHandler().onReady(upload);
    kickJobs();
  },
  onDelete: (input) => getPastPaperUploadHandler().onDelete?.(input) ?? Promise.resolve(),
};

/** E-007: mark schemes. A link chosen before the upload was ready is matched once it is; deleting it withdraws its evidence. */
const markSchemes: MaterialKindHandler = {
  kinds: ["mark_scheme"],
  async onReady(upload) {
    await getKeyMarkSchemeHandler().onReady(upload);
    kickJobs();
  },
  onDelete: (input) => getKeyMarkSchemeHandler().onDelete?.(input) ?? Promise.resolve(),
};

const assignments: MaterialKindHandler = {
  kinds: ["assignment"],
  async onReady(upload) {
    await getAssignmentUploadHandler().onReady(upload);
  },
};

const timetables: MaterialKindHandler = {
  kinds: ["timetable"],
  async onReady(upload) { await getTimetableHandler().onReady(upload); },
};

export const materialHandlers: MaterialKindHandler[] = [pastPapers, markSchemes, assignments, timetables];
