import { createTypedAssignment, deleteAssignmentsForUpload, getModuleCurriculum, listModuleConceptTexts, releaseUploadItems, withdrawKeyEvidence } from "@tutorio/db";
import { paperEnv, type PastPaperOptions } from "../past-papers/env";
import { EXTRACT_BUDGET, extractQuestionItems } from "../past-papers/extract";
import type { MaterialKindHandler } from "../materials/handlers";

/** Assignment uploads reuse the checked question extractor, but store private assignment rows instead of paper rows. */
export function createAssignmentUploadHandler(options: PastPaperOptions): MaterialKindHandler {
  const env = paperEnv(options);
  return {
    kinds: ["assignment"],
    async onReady({ userId, upload, chunks }) {
      if (upload.moduleId === null) return;
      const link = await getModuleCurriculum(options.db, upload.moduleId);
      const concepts = await listModuleConceptTexts(options.db, upload.moduleId);
      if (link === null || concepts.length === 0) return;
      const scope = { userId, sessionId: null, budgetExceeded: false, spend: { tokens: 0, calls: 0, ...EXTRACT_BUDGET } };
      const extracted = await extractQuestionItems(env, scope, { text: chunks.map((chunk) => chunk.text).join("\n\n"), concepts, purpose: "assignment" });
      if (!extracted.ok) return;
      const stems = new Map(extracted.value.stems.map((stem) => [stem.key, stem.text]));
      await createTypedAssignment(options.db, {
        userId,
        moduleId: upload.moduleId,
        uploadId: upload.id,
        title: upload.fileName.slice(0, 120),
        questions: extracted.value.items.map((item) => ({
          prompt: [item.stemKey === null ? "" : (stems.get(item.stemKey) ?? ""), item.prompt].filter(Boolean).join("\n\n"),
          conceptIds: item.conceptIds,
          itemType: item.itemType,
          language: item.codeLanguage ?? "python",
          marks: item.marks,
          options: item.options,
          needsDiagram: item.diagramNote !== null,
          diagramNote: item.diagramNote,
        })),
      }, options.now());
    },
    async onDelete({ userId, uploadId }) {
      await deleteAssignmentsForUpload(options.db, userId, uploadId);
      await withdrawKeyEvidence(options.db, { uploadId }, options.now());
      await releaseUploadItems(options.db, userId, uploadId, options.now());
    },
  };
}
