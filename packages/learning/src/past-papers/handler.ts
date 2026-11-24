import {
  cancelJob,
  createPastPaper,
  getLiveJob,
  getModuleCurriculum,
  getPaperById,
  getPaperByUpload,
  listMaterialChunks,
  listModuleConceptTexts,
  listPapersReadyToExtract,
  releaseUploadItems,
  storePaperExtraction,
  updatePaperStatus,
  withdrawKeyEvidence,
} from "@tutorio/db";
import type { JobHandler, JobSweep } from "../jobs/runner";
import type { MaterialKindHandler } from "../materials/handlers";
import type { Scope } from "../env";
import { JOB_EXTRACT_PAPER, paperEnv, type PastPaperOptions } from "./env";
import { EXTRACT_BUDGET, extractQuestionItems, type ExtractionNote } from "./extract";

/** How often the sweep looks for papers whose module has got a map since they were uploaded. */
export const AWAITING_MAP_SWEEP_MS = 2 * 60_000;
const SWEEP_BATCH = 50;

/**
 * The `past_paper` upload handler (C-3). A ready upload gets a paper row and, when its module already has a map, an
 * extraction job; without a map the paper waits and a sweep starts it later. Deleting the upload withdraws the key
 * evidence it contributed, then removes what was extracted from it (D-21).
 */
export function createPastPaperUploadHandler(opts: PastPaperOptions): MaterialKindHandler {
  const { db, now } = opts;
  return {
    kinds: ["past_paper"],
    async onReady({ userId, upload }) {
      if (upload.moduleId === null) return;
      const link = await getModuleCurriculum(db, upload.moduleId);
      const hasMap = link !== null && (await listModuleConceptTexts(db, upload.moduleId)).length > 0;
      const paper = await createPastPaper(db, { uploadId: upload.id, userId, moduleId: upload.moduleId, status: hasMap ? "extracting" : "awaiting_map" }, now());
      if (hasMap && paper.status === "extracting") {
        await opts.jobs.enqueue({ kind: JOB_EXTRACT_PAPER, dedupeKey: paper.id, payload: { paperId: paper.id }, userId, maxAttempts: 1 });
      }
    },
    async onDelete({ userId, uploadId }) {
      const paper = await getPaperByUpload(db, userId, uploadId);
      if (paper !== null) {
        const live = await getLiveJob(db, JOB_EXTRACT_PAPER, paper.id);
        if (live !== null) await cancelJob(db, live.id, now());
      }
      // Evidence first, while the rows still point at the upload (the foreign key is ON DELETE SET NULL).
      await withdrawKeyEvidence(db, { uploadId }, now());
      await releaseUploadItems(db, userId, uploadId, now());
    },
  };
}

/** The `past_paper.extract` job: reads the paper's text, extracts items under the D-33 budget, stores them for review. */
export function createPastPaperJobHandlers(opts: PastPaperOptions): Record<string, JobHandler> {
  const { db, now } = opts;
  const env = paperEnv(opts);

  const extract: JobHandler = async (job) => {
    const paperId = typeof job.payload["paperId"] === "string" ? job.payload["paperId"] : "";
    const paper = await getPaperById(db, paperId);
    if (paper === null || job.userId !== paper.userId) return { ok: false, code: "not_found", retry: false };
    if (paper.status === "review" || paper.status === "confirmed") return { ok: true, result: { already: true } };

    const link = await getModuleCurriculum(db, paper.moduleId);
    const concepts = link === null ? [] : await listModuleConceptTexts(db, paper.moduleId);
    if (link === null || concepts.length === 0) {
      await updatePaperStatus(db, paper.id, { status: "awaiting_map" }, now());
      return { ok: true, result: { waiting: true } };
    }
    await updatePaperStatus(db, paper.id, { status: "extracting" }, now());

    const chunks = await listMaterialChunks(db, paper.userId, paper.uploadId);
    const text = chunks.map((c) => c.text).join("\n\n");
    const scope: Scope = {
      userId: paper.userId,
      sessionId: null,
      budgetExceeded: false,
      spend: { tokens: 0, calls: 0, maxTokens: EXTRACT_BUDGET.maxTokens, maxCalls: EXTRACT_BUDGET.maxCalls },
    };
    const result = await extractQuestionItems(env, scope, { text, concepts, purpose: "past_paper" });
    if (!result.ok) {
      const note: ExtractionNote = result.error.message === "too_long_for_extraction" || result.error.message === "no_questions_found" ? result.error.message : "ai_unavailable";
      await updatePaperStatus(db, paper.id, { status: "failed", noteCode: note }, now());
      return { ok: false, code: note, retry: false };
    }

    const x = result.value;
    const stored = await storePaperExtraction(
      db,
      {
        paperId: paper.id,
        curriculumId: link.curriculumId,
        meta: x.paper,
        stems: x.stems,
        items: x.items.map((it) => ({
          number: it.number,
          stemKey: it.stemKey,
          prompt: it.prompt,
          itemType: it.itemType,
          marks: it.marks,
          options: it.options,
          language: it.codeLanguage ?? "python",
          diagramNote: it.diagramNote,
          needsDiagram: it.diagramNote !== null,
          conceptIds: it.conceptIds,
          printedAnswer: it.printedAnswer,
        })),
      },
      now(),
    );
    return { ok: true, result: { items: x.items.length, problems: x.problems.length, stored } };
  };

  return { [JOB_EXTRACT_PAPER]: extract };
}

/** Starts the papers that were waiting for their module's map (acceptance 1: within 5 minutes of the map existing). */
export function createPastPaperSweep(opts: Pick<PastPaperOptions, "db" | "now">): JobSweep {
  return {
    name: "past_paper.awaiting_map",
    everyMs: AWAITING_MAP_SWEEP_MS,
    async run(ctx) {
      let enqueued = 0;
      for (const paper of await listPapersReadyToExtract(opts.db, SWEEP_BATCH)) {
        await updatePaperStatus(opts.db, paper.id, { status: "extracting" }, opts.now());
        await ctx.enqueue({ kind: JOB_EXTRACT_PAPER, dedupeKey: paper.id, payload: { paperId: paper.id }, userId: paper.userId, maxAttempts: 1 });
        enqueued += 1;
      }
      return enqueued;
    },
  };
}
