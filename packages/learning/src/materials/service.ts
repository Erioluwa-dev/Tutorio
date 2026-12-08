import type { Attachment } from "@tutorio/ai";
import { DEFAULT_MATERIAL_KIND, type MaterialKind } from "@tutorio/core";
import {
  createMaterialUpload,
  deleteMaterialUpload,
  deleteMaterialUploads,
  getMaterialUpload,
  insertMaterialChunkConcepts,
  countModuleUploads,
  insertMaterialChunks,
  deleteMaterialChunks,
  insertMaterialChunkPages,
  isEnrolledInModule,
  listChunkConceptIds,
  listMaterialStorageKeys,
  listMaterialUploads,
  listOwnedCourseConcepts,
  listModuleConceptTexts,
  listUnmappedModuleChunks,
  listUploadRefs,
  refreshMappedChunkCounts,
  searchMaterialChunks,
  updateMaterialUpload,
  reserveMaterialUpload,
  type Db,
  type MaterialChunkOrigin,
  type MaterialOwner,
  type MaterialUploadRow,
} from "@tutorio/db";
import type { z } from "zod";
import type { RunBuffer } from "../env";
import { attemptsOf, recordRuns, type TelemetryErrorHandler } from "../run-telemetry";
import type { LlmGateway } from "../types";
import { chunkText, CHUNK_LIMITS, pageOffsets, type PageOffset } from "./chunk";
import type { MaterialKindHandler } from "./handlers";
import { cleanText, extractDocx, extractPdf, EXTRACTION_LIMITS, type ExtractFailure } from "./extract";
import { MAPPING, MATERIAL_LIMITS, MAX_FIGURES_PER_FILE, STALE_PROCESSING_MS, type MaterialLimits } from "./limits";
import { validMappings } from "./map";
import { materialMessage, type MaterialErrorCode, type MaterialNoteCode } from "./messages";
import { mappingPrompt, MappingSchema, transcribePrompt, TranscriptSchema, type Figure, type NoteHit, type Prompt, fenceNotes } from "./prompts";
import { isImageMime, sniffMime, type MaterialMime, DOCX_MIME } from "./sniff";
import { materialKey, type ObjectStore } from "./storage";
import { MetadataStripError, stripImageMetadata } from "./strip-metadata";

export type MaterialResult<T> = { ok: true; value: T } | { ok: false; error: { code: MaterialErrorCode; message: string } };

const ok = <T>(value: T): MaterialResult<T> => ({ ok: true, value });
const fail = (code: MaterialErrorCode): { ok: false; error: { code: MaterialErrorCode; message: string } } => ({
  ok: false,
  error: { code, message: materialMessage(code) },
});

export const TRANSCRIBE_ROLE = "material.transcribe";
export const MAP_ROLE = "material.map";

export type MaterialStatus = "processing" | "ready" | "failed";

export interface MaterialView {
  id: string;
  /** Exactly one of `courseId` and `moduleId` is set. */
  courseId: string | null;
  moduleId: string | null;
  kind: MaterialKind;
  fileName: string;
  mimeType: MaterialMime;
  sizeBytes: number;
  status: MaterialStatus;
  /** Why it failed, or a notice on a ready upload. `materialMessage(code)` is the student-facing text. */
  noteCode: MaterialErrorCode | MaterialNoteCode | null;
  extraction: "text" | "ai" | null;
  chunkCount: number;
  mappedChunkCount: number;
  createdAt: string;
}

export interface NoteSearchHit {
  chunkId: string;
  uploadId: string;
  fileName: string;
  /** Position of the passage within its file, starting at 0. */
  position: number;
  text: string;
  /** Whether the passage is page text, a model's exact reading, or a model's description of a figure. */
  origin: MaterialChunkOrigin;
  rank: number;
  conceptIds: string[];
}

/**
 * What happened, with no content in it: type, size, outcome and timing only (docs/07 "Logging").
 * The app decides where these go.
 */
export interface MaterialEvent {
  event: "material.upload" | "material.delete" | "material.search" | "material.read" | "material.handler";
  mimeType?: string;
  sizeBytes?: number;
  kind?: MaterialKind;
  outcome: "ready" | "failed" | "rejected" | "ok";
  code?: string;
  extraction?: "text" | "ai";
  chunks?: number;
  mappedChunks?: number;
  modelCalls?: number;
  ms: number;
}

export interface MaterialsServiceOptions {
  /** Told when an agent_run row could not be written (ids only); the upload still succeeds. */
  onTelemetryError?: TelemetryErrorHandler;
  db: Db;
  gateway: LlmGateway;
  store: ObjectStore;
  now: () => Date;
  newId?: () => string;
  /** The buffer whose `onRun` is wired into the gateway, so failed provider attempts reach agent_run too. */
  runs?: RunBuffer;
  limits?: Partial<MaterialLimits>;
  /** Per-kind handlers (C-3), called after an upload is ready and before it is deleted. Their failures never fail the upload. */
  handlers?: readonly MaterialKindHandler[];
  onEvent?: (event: MaterialEvent) => void;
}

export interface UploadOptions {
  /** What the student said the file is. Defaults to lecture notes. */
  kind?: MaterialKind;
}

export interface UploadFile {
  /** Name as the client sent it; only ever shown back to the same student. */
  name: string;
  bytes: Uint8Array;
}

function displayName(raw: string): string {
  const base = raw.split(/[\\/]/).pop() ?? "";
  const cleaned = base.replace(/[\u0000-\u001f\u007f<>]/g, "").trim().slice(0, 120);
  return cleaned === "" ? "upload" : cleaned;
}

function toView(row: MaterialUploadRow, now: Date): MaterialView {
  const stale = row.status === "processing" && now.getTime() - row.createdAt.getTime() > STALE_PROCESSING_MS;
  return {
    id: row.id,
    courseId: row.courseId,
    moduleId: row.moduleId,
    kind: row.kind,
    fileName: row.fileName,
    mimeType: row.mimeType as MaterialMime,
    sizeBytes: row.sizeBytes,
    status: stale ? "failed" : row.status,
    noteCode: stale ? "timed_out" : (row.noteCode as MaterialView["noteCode"]),
    extraction: row.extraction as MaterialView["extraction"],
    chunkCount: row.chunkCount,
    mappedChunkCount: row.mappedChunkCount,
    createdAt: row.createdAt.toISOString(),
  };
}

export function createMaterialsService(opts: MaterialsServiceOptions) {
  const { db, gateway, store } = opts;
  const limits: MaterialLimits = { ...MATERIAL_LIMITS, ...opts.limits };
  const newId = opts.newId ?? ((): string => crypto.randomUUID());
  const emit = (event: Omit<MaterialEvent, "ms">, started: number): void => {
    try {
      opts.onEvent?.({ ...event, ms: opts.now().getTime() - started });
    } catch {
      /* telemetry must never break a request */
    }
  };

  /** One gateway call with agent_run telemetry. Null on any failure. The output is not stored: it is the student's text. */
  async function callModel<S extends z.ZodType>(
    userId: string,
    uploadId: string,
    call: { role: string; tier: "fast" | "standard"; prompt: Prompt; schema: S; attachments?: Attachment[] },
  ): Promise<z.output<S> | null> {
    const traceId = newId();
    const res = await gateway.call({
      tier: call.tier,
      role: call.role,
      system: call.prompt.system,
      user: call.prompt.user,
      schema: call.schema,
      traceId,
      ...(call.attachments === undefined ? {} : { attachments: call.attachments }),
    });
    await recordRuns(db, { sessionId: null, userId, traceId, inputReference: `material:${uploadId}` }, attemptsOf(opts.runs, traceId, res), null, opts.onTelemetryError);
    return res.ok ? res.output : null;
  }

  async function transcribe(userId: string, uploadId: string, mime: MaterialMime, bytes: Uint8Array, name: string): Promise<{ text: string; figures: Figure[] } | null> {
    const kind = isImageMime(mime) ? "image" : "document";
    const out = await callModel(userId, uploadId, {
      role: TRANSCRIBE_ROLE,
      // The fast tier has image- and document-capable targets; the gateway skips any target without the capability.
      tier: "fast",
      prompt: transcribePrompt(kind),
      schema: TranscriptSchema,
      attachments: [{ kind, mimeType: mime, data: Buffer.from(bytes).toString("base64"), name }],
    });
    return out === null ? null : { text: cleanText(out.text), figures: out.figures };
  }

  /**
   * Splits text into passages and appends one passage per non-empty figure, so a diagram is never mixed into the
   * transcript (D-41). Null when there is nothing to keep.
   */
  function buildChunks(
    rawText: string,
    offsets: PageOffset[],
    textOrigin: MaterialChunkOrigin,
    figures: readonly Figure[],
    truncatedBefore: boolean,
  ): { chunks: { id: string; position: number; text: string; origin: MaterialChunkOrigin }[]; pages: { chunkId: string; pageFrom: number; pageTo: number }[]; truncated: boolean } | null {
    let text = rawText;
    let truncated = truncatedBefore;
    if (text.length > EXTRACTION_LIMITS.maxTextChars) {
      text = text.slice(0, EXTRACTION_LIMITS.maxTextChars);
      truncated = true;
    }
    const pieces = chunkText(text, CHUNK_LIMITS, offsets);
    const described = figures
      .map((f) => ({ kind: f.kind, description: cleanText(f.description), structured: cleanText(f.structured) }))
      .filter((f) => f.description !== "" || f.structured !== "")
      .slice(0, MAX_FIGURES_PER_FILE)
      .map((f) => `Figure (${f.kind}): ${[f.description, f.structured].filter((part) => part !== "").join("\n\n")}`.slice(0, CHUNK_LIMITS.maxChars));
    if (pieces.length === 0 && described.length === 0) return null;
    if (pieces.length >= CHUNK_LIMITS.maxChunks && text.length > CHUNK_LIMITS.maxChunks * CHUNK_LIMITS.targetChars) truncated = true;
    const chunks = [
      ...pieces.map((piece) => ({ id: newId(), text: piece.text, origin: textOrigin })),
      ...described.map((d) => ({ id: newId(), text: d, origin: "ai_described" as const })),
    ].map((c, position) => ({ ...c, position }));
    const pages = pieces.flatMap((piece, i) => {
      const chunk = chunks[i];
      return chunk === undefined || piece.pageFrom == null || piece.pageTo === null ? [] : [{ chunkId: chunk.id, pageFrom: piece.pageFrom, pageTo: piece.pageTo }];
    });
    return { chunks, pages, truncated };
  }

  /** Links chunks to concepts, batch by batch. A failed batch only leaves its chunks unlinked. */
  async function mapChunks(
    userId: string,
    uploadId: string,
    chunks: { id: string; text: string }[],
    concepts: { id: string; name: string; description: string }[],
  ): Promise<{ mapped: number; calls: number }> {
    if (concepts.length === 0 || chunks.length === 0) return { mapped: 0, calls: 0 };
    const listed = concepts.slice(0, MAPPING.maxConceptsInPrompt);
    const conceptIds = new Set(listed.map((c) => c.id));
    const links: { chunkId: string; conceptId: string }[] = [];
    const mappedChunks = new Set<string>();
    let calls = 0;
    for (let i = 0; i < chunks.length && calls < MAPPING.maxCalls; i += MAPPING.chunksPerCall) {
      const batch = chunks.slice(i, i + MAPPING.chunksPerCall);
      const labels = new Map(batch.map((c, n) => [`c${String(n + 1)}`, c.id] as const));
      calls += 1;
      const out = await callModel(userId, uploadId, {
        role: MAP_ROLE,
        tier: "fast",
        prompt: mappingPrompt(listed, batch.map((c, n) => ({ label: `c${String(n + 1)}`, text: c.text }))),
        schema: MappingSchema,
      });
      if (out === null) continue;
      for (const [chunkId, ids] of validMappings(out, labels, conceptIds)) {
        mappedChunks.add(chunkId);
        for (const conceptId of ids) links.push({ chunkId, conceptId });
      }
    }
    await insertMaterialChunkConcepts(db, userId, links);
    return { mapped: mappedChunks.size, calls };
  }

  const handlersFor = (kind: MaterialKind): readonly MaterialKindHandler[] => (opts.handlers ?? []).filter((h) => h.kinds.includes(kind));

  /** Handlers run one after another; a handler that throws is recorded by code and never fails the upload or its siblings. */
  async function runOnReady(ready: Parameters<MaterialKindHandler["onReady"]>[0]): Promise<void> {
    for (const h of handlersFor(ready.upload.kind)) {
      const started = opts.now().getTime();
      try {
        await h.onReady(ready);
      } catch (error) {
        emit({ event: "material.handler", kind: ready.upload.kind, outcome: "failed", code: error instanceof Error ? error.name : "error" }, started);
      }
    }
  }

  async function runOnDelete(userId: string, refs: readonly { id: string; kind: MaterialKind; courseId: string | null; moduleId: string | null }[]): Promise<void> {
    for (const ref of refs) {
      const owner: MaterialOwner = ref.moduleId !== null ? { moduleId: ref.moduleId } : { courseId: ref.courseId ?? "" };
      for (const h of handlersFor(ref.kind)) {
        if (h.onDelete === undefined) continue;
        const started = opts.now().getTime();
        try {
          await h.onDelete({ userId, uploadId: ref.id, owner, kind: ref.kind });
        } catch (error) {
          emit({ event: "material.handler", kind: ref.kind, outcome: "failed", code: error instanceof Error ? error.name : "error" }, started);
        }
      }
    }
  }

  /** Reads the file and fills the database. Never throws; the outcome is recorded on the upload. */
  async function process(userId: string, row: MaterialUploadRow, owner: MaterialOwner, mime: MaterialMime, bytes: Uint8Array, started: number): Promise<MaterialView> {
    let calls = 0;
    const finish = async (
      patch: Parameters<typeof updateMaterialUpload>[3],
      detail: { code?: string; extraction?: "text" | "ai"; chunks?: number; mapped?: number },
    ): Promise<MaterialView> => {
      await updateMaterialUpload(db, userId, row.id, patch, opts.now());
      emit(
        {
          event: "material.upload",
          mimeType: mime,
          sizeBytes: row.sizeBytes,
          kind: row.kind,
          outcome: patch.status === "ready" ? "ready" : "failed",
          ...(detail.code === undefined ? {} : { code: detail.code }),
          ...(detail.extraction === undefined ? {} : { extraction: detail.extraction }),
          ...(detail.chunks === undefined ? {} : { chunks: detail.chunks }),
          ...(detail.mapped === undefined ? {} : { mappedChunks: detail.mapped }),
          modelCalls: calls,
        },
        started,
      );
      const fresh = await getMaterialUpload(db, userId, row.id);
      return toView(fresh ?? row, opts.now());
    };
    const failed = (code: MaterialErrorCode): Promise<MaterialView> => finish({ status: "failed", noteCode: code }, { code });

    try {
      let text: string;
      let figures: Figure[] = [];
      let truncated = false;
      let offsets: PageOffset[] = [];
      let extraction: "text" | "ai" = "text";
      // Words a model read from a picture are "transcribed"; a text layer is "text".
      let textOrigin: MaterialChunkOrigin = "text";
      const needsAi = async (): Promise<MaterialView | null> => {
        calls += 1;
        const t = await transcribe(userId, row.id, mime, bytes, row.fileName);
        if (t === null) return failed("ai_unavailable");
        text = t.text;
        figures = t.figures;
        extraction = "ai";
        textOrigin = "transcribed";
        return null;
      };

      text = "";
      if (isImageMime(mime)) {
        const early = await needsAi();
        if (early !== null) return early;
      } else {
        const result = mime === DOCX_MIME ? extractDocx(bytes) : await extractPdf(bytes);
        if (result.ok) {
          text = result.text;
          truncated = result.truncated;
          if (result.pages !== null) offsets = pageOffsets(result.pages);
        } else if (result.reason === "no_text" && mime === "application/pdf") {
          // A scan: no text layer, so a model reads the pages.
          const early = await needsAi();
          if (early !== null) return early;
        } else {
          return await failed(result.reason satisfies ExtractFailure);
        }
      }

      const built = buildChunks(text, offsets, textOrigin, figures, truncated);
      if (built === null) return await failed("no_text");
      const { chunks, pages } = built;
      truncated = built.truncated;
      await db.transaction(async (tx) => {
        await insertMaterialChunks(tx, userId, row.id, owner, chunks);
        await insertMaterialChunkPages(tx, pages);
      });

      // A module's chunks are mapped to its shared concept map when it has one; otherwise they stay unmapped until it is built.
      const concepts = "courseId" in owner ? ((await listOwnedCourseConcepts(db, userId, owner.courseId)) ?? []) : await listModuleConceptTexts(db, owner.moduleId);
      const mapping = await mapChunks(userId, row.id, chunks, concepts);
      calls += mapping.calls;

      const view = await finish(
        {
          status: "ready",
          extraction,
          chunkCount: chunks.length,
          mappedChunkCount: mapping.mapped,
          noteCode: truncated ? ("truncated" satisfies MaterialNoteCode) : null,
        },
        { extraction, chunks: chunks.length, mapped: mapping.mapped },
      );
      await runOnReady({ userId, owner, upload: view, chunks });
      return view;
    } catch (error) {
      // Only the error's name: messages from parsers can quote the document.
      return await finish({ status: "failed", noteCode: "processing_failed" }, { code: error instanceof Error ? error.name : "error" });
    }
  }

  /** Whether the student may use this owner: their own course, or a module they are enrolled in. */
  async function canUse(userId: string, owner: MaterialOwner): Promise<boolean> {
    return "courseId" in owner ? (await listOwnedCourseConcepts(db, userId, owner.courseId)) !== null : isEnrolledInModule(db, userId, owner.moduleId);
  }

  async function upload(userId: string, owner: MaterialOwner, file: UploadFile, kind: MaterialKind): Promise<MaterialResult<MaterialView>> {
    const started = opts.now().getTime();
    const reject = (code: MaterialErrorCode, mimeType?: string): MaterialResult<MaterialView> => {
      emit({ event: "material.upload", ...(mimeType === undefined ? {} : { mimeType }), sizeBytes: file.bytes.length, kind, outcome: "rejected", code }, started);
      return fail(code);
    };

    if (!(await canUse(userId, owner))) return reject("not_found");
    if (file.bytes.length === 0) return reject("empty_file");
    if (file.bytes.length > limits.maxFileBytes) return reject("too_large");
    const mime = sniffMime(file.bytes);
    if (mime === null) return reject("unsupported_type");

    let stored = file.bytes;
    if (isImageMime(mime)) {
      try {
        stored = stripImageMetadata(file.bytes, mime);
      } catch (error) {
        if (error instanceof MetadataStripError) return reject("unreadable", mime);
        throw error;
      }
    }

    // Keep the reservation on storage, extraction or provider failure, and after deletion.
    if (!(await reserveMaterialUpload(db, userId, file.bytes.length, limits, opts.now()))) return reject("daily_limit", mime);

    const id = newId();
    const key = materialKey(userId, id);
    try {
      await store.put(key, stored, { contentType: mime });
    } catch {
      return reject("storage_unavailable", mime);
    }
    const row = await createMaterialUpload(
      db,
      userId,
      { id, kind, ...owner, fileName: displayName(file.name), mimeType: mime, sizeBytes: stored.length, storageKey: key },
      opts.now(),
    );
    if (row === null) {
      await store.delete(key);
      return reject("not_found", mime);
    }
    return ok(await process(userId, row, owner, mime, stored, started));
  }

  /** Upload to one of the student's topic courses. */
  const uploadMaterial = (userId: string, courseId: string, file: UploadFile, options: UploadOptions = {}): Promise<MaterialResult<MaterialView>> =>
    upload(userId, { courseId }, file, options.kind ?? DEFAULT_MATERIAL_KIND);

  /** Upload to a university module; the student must be enrolled in it. Chunks are stored unmapped. */
  const uploadModuleMaterial = (userId: string, moduleId: string, file: UploadFile, options: UploadOptions = {}): Promise<MaterialResult<MaterialView>> =>
    upload(userId, { moduleId }, file, options.kind ?? DEFAULT_MATERIAL_KIND);

  /** Listing needs ownership, not enrolment: a student who left a module still sees (and can delete) their own files. */
  async function list(userId: string, owner: MaterialOwner): Promise<MaterialView[] | null> {
    const now = opts.now();
    const rows = (await listMaterialUploads(db, userId, owner)).map((r) => toView(r, now));
    return rows.length > 0 || (await canUse(userId, owner)) ? rows : null;
  }

  const listMaterials = (userId: string, courseId: string): Promise<MaterialView[] | null> => list(userId, { courseId });
  /** Null unless the student is enrolled in the module or has files in it. */
  const listModuleMaterials = (userId: string, moduleId: string): Promise<MaterialView[] | null> => list(userId, { moduleId });

  /** Deletes the file first, then the row (which takes its chunks and concept links with it). A file that cannot be deleted keeps its row, so it can be retried. */
  async function deleteMaterial(userId: string, uploadId: string): Promise<MaterialResult<null>> {
    const started = opts.now().getTime();
    const row = await getMaterialUpload(db, userId, uploadId);
    if (row === null) return fail("not_found");
    try {
      await store.delete(row.storageKey);
    } catch {
      emit({ event: "material.delete", mimeType: row.mimeType, sizeBytes: row.sizeBytes, outcome: "failed", code: "storage_unavailable" }, started);
      return fail("storage_unavailable");
    }
    await runOnDelete(userId, [{ id: row.id, kind: row.kind, courseId: row.courseId, moduleId: row.moduleId }]);
    await deleteMaterialUpload(db, userId, uploadId, opts.now());
    emit({ event: "material.delete", mimeType: row.mimeType, sizeBytes: row.sizeBytes, outcome: "ok" }, started);
    return ok(null);
  }

  /** Only a picture or scan a model read, of a kind with no ready-handler. Handlers are not idempotent, so they are never re-run. */
  const canReread = (u: { status: string; extraction: string | null; mimeType: string; kind: MaterialKind }): boolean =>
    u.status === "ready" && u.extraction === "ai" && (isImageMime(u.mimeType as MaterialMime) || u.mimeType === "application/pdf") && handlersFor(u.kind).length === 0;

  /**
   * Reads a picture or scanned PDF again with the current prompt (so older uploads gain their figures). It charges the
   * same daily quota as an upload. The new reading is made before anything is touched, then the passages are swapped in
   * one transaction: any failure leaves the earlier passages and status as they were. Kind handlers are not re-run
   * (they are not idempotent), so kinds that have them cannot be re-read.
   */
  async function rereadMaterial(userId: string, uploadId: string): Promise<MaterialResult<MaterialView>> {
    const started = opts.now().getTime();
    const row = await getMaterialUpload(db, userId, uploadId);
    if (row === null) return fail("not_found");
    const mime = row.mimeType as MaterialMime;
    if (!canReread(row)) return fail("cannot_reread");

    const event = (outcome: "ready" | "failed" | "rejected", detail: { code?: string; chunks?: number; mapped?: number; calls?: number }): void => {
      emit(
        {
          event: "material.upload",
          mimeType: mime,
          sizeBytes: row.sizeBytes,
          kind: row.kind,
          outcome,
          ...(detail.code === undefined ? {} : { code: detail.code }),
          ...(outcome === "ready" ? { extraction: "ai" as const } : {}),
          ...(detail.chunks === undefined ? {} : { chunks: detail.chunks }),
          ...(detail.mapped === undefined ? {} : { mappedChunks: detail.mapped }),
          ...(detail.calls === undefined ? {} : { modelCalls: detail.calls }),
        },
        started,
      );
    };
    const stop = (code: MaterialErrorCode, calls = 0): MaterialResult<MaterialView> => {
      event("rejected", { code, calls });
      return fail(code);
    };

    // Reserved before any model work and kept on failure, exactly like an upload.
    if (!(await reserveMaterialUpload(db, userId, row.sizeBytes, limits, opts.now()))) return stop("daily_limit");
    let bytes: Uint8Array | null;
    try {
      bytes = await store.get(row.storageKey);
    } catch {
      return stop("storage_unavailable");
    }
    if (bytes === null) return stop("not_found");

    let calls = 1;
    const t = await transcribe(userId, row.id, mime, bytes, row.fileName);
    if (t === null) return stop("ai_unavailable", calls);
    const built = buildChunks(t.text, [], "transcribed", t.figures, false);
    if (built === null) return stop("no_text", calls);

    const owner: MaterialOwner = row.courseId === null ? { moduleId: row.moduleId ?? "" } : { courseId: row.courseId };
    const { chunks } = built;
    try {
      await db.transaction(async (tx) => {
        await deleteMaterialChunks(tx, userId, row.id);
        await insertMaterialChunks(tx, userId, row.id, owner, chunks);
        await updateMaterialUpload(
          tx,
          userId,
          row.id,
          { status: "ready", extraction: "ai", chunkCount: chunks.length, mappedChunkCount: 0, noteCode: built.truncated ? ("truncated" satisfies MaterialNoteCode) : null },
          opts.now(),
        );
      });
    } catch (error) {
      // The transaction rolled back, so the earlier reading is intact. Only the error's name is kept.
      event("failed", { code: error instanceof Error ? error.name : "error", calls });
      return fail("processing_failed");
    }

    // Same mapping as a first upload; a failed batch only leaves its chunks unlinked.
    const concepts = "courseId" in owner ? ((await listOwnedCourseConcepts(db, userId, owner.courseId)) ?? []) : await listModuleConceptTexts(db, owner.moduleId);
    const mapping = await mapChunks(userId, row.id, chunks, concepts);
    calls += mapping.calls;
    await updateMaterialUpload(db, userId, row.id, { status: "ready", mappedChunkCount: mapping.mapped }, opts.now());
    event("ready", { chunks: chunks.length, mapped: mapping.mapped, calls });
    const fresh = await getMaterialUpload(db, userId, row.id);
    return ok(toView(fresh ?? row, opts.now()));
  }

  /**
   * Deletes every file, chunk and link of a student, or of one of their courses. An account or course deletion path
   * must call this before the database rows go: foreign keys remove the rows on their own, but not the stored files.
   */
  async function deleteAll(userId: string, owner?: MaterialOwner): Promise<number> {
    const keys = await listMaterialStorageKeys(db, userId, owner);
    for (const key of keys) await store.delete(key);
    await runOnDelete(userId, await listUploadRefs(db, userId, owner));
    await deleteMaterialUploads(db, userId, owner, opts.now());
    return keys.length;
  }
  const deleteAllMaterials = (userId: string, courseId?: string): Promise<number> => deleteAll(userId, courseId === undefined ? undefined : { courseId });
  /** The same for one module (for example when a student leaves it and asks for their files to go). */
  const deleteAllModuleMaterials = (userId: string, moduleId: string): Promise<number> => deleteAll(userId, { moduleId });

  /**
   * Links the student's unlinked passages in a module to the module's concept map (the `module.map_chunks` job).
   * Does nothing until the module has a map. Returns how many passages were linked.
   */
  async function mapModuleChunks(userId: string, moduleId: string): Promise<{ mapped: number; calls: number }> {
    if (!(await isEnrolledInModule(db, userId, moduleId))) return { mapped: 0, calls: 0 };
    const concepts = await listModuleConceptTexts(db, moduleId);
    if (concepts.length === 0) return { mapped: 0, calls: 0 };
    const chunks = await listUnmappedModuleChunks(db, userId, moduleId, MAPPING.maxCalls * MAPPING.chunksPerCall);
    if (chunks.length === 0) return { mapped: 0, calls: 0 };
    const result = await mapChunks(userId, `module:${moduleId}`, chunks, concepts);
    await refreshMappedChunkCounts(db, userId, moduleId);
    return result;
  }

  /** Whether the student is enrolled in the module (the only thing that lets them add files). */
  const isEnrolled = (userId: string, moduleId: string): Promise<boolean> => isEnrolledInModule(db, userId, moduleId);
  /** Files per module for this student, so the semester screen can say "N files saved" on a module they left. */
  const moduleFileCounts = (userId: string): Promise<Map<string, number>> => countModuleUploads(db, userId);

  /** The original bytes, for the owner only (the route that serves them streams these; there is no public URL). */
  async function readMaterialFile(userId: string, uploadId: string): Promise<MaterialResult<{ bytes: Uint8Array; mimeType: MaterialMime; fileName: string }>> {
    const started = opts.now().getTime();
    const row = await getMaterialUpload(db, userId, uploadId);
    if (row === null || row.status === "failed") return fail("not_found");
    let bytes: Uint8Array | null;
    try {
      bytes = await store.get(row.storageKey);
    } catch {
      return fail("storage_unavailable");
    }
    if (bytes === null) return fail("not_found");
    emit({ event: "material.read", mimeType: row.mimeType, sizeBytes: row.sizeBytes, outcome: "ok" }, started);
    return ok({ bytes, mimeType: row.mimeType as MaterialMime, fileName: row.fileName });
  }

  /**
   * Full-text search over the student's own uploaded notes in one course. Scoped to `userId` inside the query itself.
   * Put the results in a prompt only through `fenceNotes`. Vector or hybrid search would slot in here: embed the
   * chunks when they are inserted, then rank by a blend of this rank and vector similarity inside `searchMaterialChunks`.
   */
  async function search(
    userId: string,
    owner: MaterialOwner,
    query: string,
    options: { limit?: number; conceptId?: string; kind?: MaterialKind },
  ): Promise<MaterialResult<NoteSearchHit[]>> {
    const started = opts.now().getTime();
    const q = query.replace(/\s+/g, " ").trim().slice(0, 200);
    if (q === "") return fail("invalid_query");
    if ("moduleId" in owner && !(await isEnrolledInModule(db, userId, owner.moduleId))) return fail("not_found");
    const hits = await searchMaterialChunks(db, {
      userId,
      ...owner,
      query: q,
      conceptId: options.conceptId,
      kind: options.kind,
      limit: Math.min(Math.max(options.limit ?? 5, 1), 20),
    });
    const concepts = await listChunkConceptIds(db, userId, hits.map((h) => h.chunkId));
    emit({ event: "material.search", outcome: "ok", chunks: hits.length }, started);
    return ok(hits.map((h) => ({ ...h, conceptIds: concepts.get(h.chunkId) ?? [] })));
  }

  const searchMyNotes = (userId: string, courseId: string, query: string, options: { limit?: number; conceptId?: string; kind?: MaterialKind } = {}) =>
    search(userId, { courseId }, query, options);
  /** The same over one module's uploads (enrolled students only); `kind` narrows it, for example to past papers. */
  const searchModuleNotes = (userId: string, moduleId: string, query: string, options: { limit?: number; kind?: MaterialKind } = {}) =>
    search(userId, { moduleId }, query, options);

  return {
    uploadMaterial,
    uploadModuleMaterial,
    listMaterials,
    listModuleMaterials,
    isEnrolled,
    moduleFileCounts,
    deleteMaterial,
    rereadMaterial,
    canReread,
    deleteAllMaterials,
    deleteAllModuleMaterials,
    mapModuleChunks,
    readMaterialFile,
    searchMyNotes,
    searchModuleNotes,
    limits,
  };
}

export type MaterialsService = ReturnType<typeof createMaterialsService>;
export { fenceNotes, type NoteHit };
