import type { Attachment } from "@tutorio/ai";
import { DEFAULT_MATERIAL_KIND, type MaterialKind } from "@tutorio/core";
import {
  acceptDropTopic,
  addUploadToDrop,
  copyUploadChunks,
  createClassDrop,
  createMaterialUpload,
  deleteClassDrop,
  findUploadByContentHash,
  getClassDrop,
  getDropAnalysis,
  listAcceptedDropTopics,
  listMasteryStates,
  listPrerequisitesOf,
  listRecentReadyDrops,
  getDropTopicOwnerDrop,
  setDropTopicStatus,
  listClassDrops,
  listDropUploads,
  refreshClassDropStatus,
  setClassDropStatus,
  type ClassDropRow,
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
import { createHash } from "node:crypto";
import type { z } from "zod";
import { buildDropQueue, type DropQueue } from "../drops/queue";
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

/** What a stored file can be: an uploaded type, or pasted text kept as a plain-text file. */
export type StoredMime = MaterialMime | "text/plain";
const TEXT_MIME = "text/plain";
/** The name shown for pasted text. */
const PASTED_NAME = "Pasted notes";
/** Most files one class drop holds. */
export const MAX_DROP_FILES = 30;

export type MaterialStatus = "processing" | "ready" | "failed";

export interface MaterialView {
  id: string;
  /** Exactly one of `courseId` and `moduleId` is set. */
  courseId: string | null;
  moduleId: string | null;
  kind: MaterialKind;
  fileName: string;
  mimeType: StoredMime;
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
  event: "material.upload" | "material.delete" | "material.search" | "material.read" | "material.handler" | "material.drop";
  mimeType?: string;
  sizeBytes?: number;
  kind?: MaterialKind;
  outcome: "ready" | "failed" | "rejected" | "ok";
  code?: string;
  extraction?: "text" | "ai";
  chunks?: number;
  mappedChunks?: number;
  modelCalls?: number;
  /** Files in a class drop; counts only, never titles or text. */
  files?: number;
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
  /**
   * Called when a class drop turns ready (every file read or failed). The analysis job hangs here (CD-004). It runs
   * once per transition, and a failure is emitted as an event and never fails the add.
   */
  onDropReady?: (drop: { userId: string; dropId: string; moduleId: string }) => void | Promise<void>;
}

export interface DropView {
  id: string;
  moduleId: string;
  title: string;
  /** `YYYY-MM-DD`, the day of the class. */
  takenOn: string;
  status: "processing" | "ready";
  fileCount: number;
  /**
   * Nothing readable is in the drop: no files yet, or every file failed. The student must add files, so the screen
   * says so instead of "Processing" (a drop with no files stays `processing` until the first one arrives).
   */
  needsFiles: boolean;
  createdAt: string;
}

/** What a class drop's analysis found, for the drop's page. Never holds passage text. */
export interface DropSummary {
  drop: DropView;
  files: { id: string; fileName: string; status: MaterialStatus }[];
  /** False until the first analysis finishes. */
  analysed: boolean;
  covered: { conceptId: string; name: string; chunkCount: number }[];
  assumed: { conceptId: string; name: string }[];
  topics: { id: string; name: string; description: string; status: "proposed" | "accepted" | "dismissed"; conceptId: string | null; passageCount: number }[];
}

/** A class with something left to learn, and the one concept to study next. */
export interface DropStep {
  dropId: string;
  moduleId: string;
  title: string;
  next: { conceptId: string; name: string; kind: "shared" | "overlay" };
}

export interface DropInput {
  title: string;
  takenOn: string;
}

/** One thing added to a drop: a picture or document, or pasted text. */
export type DropItem = { file: UploadFile } | { text: string };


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
    mimeType: row.mimeType as StoredMime,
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
  async function process(userId: string, row: MaterialUploadRow, owner: MaterialOwner, mime: StoredMime, bytes: Uint8Array, started: number): Promise<MaterialView> {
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
        // Pasted text never reaches a model; this only narrows the type.
        if (mime === TEXT_MIME) return failed("processing_failed");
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
      if (mime === TEXT_MIME) {
        // Pasted text is read as it is: no outline parser, no model.
        text = cleanText(new TextDecoder().decode(bytes));
      } else if (isImageMime(mime)) {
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
    const rows = (await listMaterialUploads(db, userId, owner, { excludeDrops: true })).map((r) => toView(r, now));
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
  async function readMaterialFile(userId: string, uploadId: string): Promise<MaterialResult<{ bytes: Uint8Array; mimeType: StoredMime; fileName: string }>> {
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
    return ok({ bytes, mimeType: row.mimeType as StoredMime, fileName: row.fileName });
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

  const toDropView = (row: ClassDropRow, statuses: readonly MaterialStatus[]): DropView => ({
    id: row.id,
    moduleId: row.moduleId,
    title: row.title,
    takenOn: row.takenOn,
    status: row.status,
    fileCount: statuses.length,
    needsFiles: statuses.every((st) => st === "failed"),
    createdAt: row.createdAt.toISOString(),
  });

  /** A real calendar day as `YYYY-MM-DD`, not later than tomorrow (a class is not in the future; a day of slack covers time zones). */
  function validTakenOn(value: string, now: Date): boolean {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
    if (m === null) return false;
    const day = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
    if (day.toISOString().slice(0, 10) !== value) return false;
    const latest = new Date(now.getTime() + 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
    return value <= latest;
  }

  async function createDrop(userId: string, moduleId: string, input: DropInput): Promise<MaterialResult<DropView>> {
    const started = opts.now().getTime();
    const title = input.title.trim();
    if (title.length < 1 || title.length > 120 || !validTakenOn(input.takenOn, opts.now())) {
      emit({ event: "material.drop", outcome: "rejected", code: "invalid_drop" }, started);
      return fail("invalid_drop");
    }
    const row = await createClassDrop(db, userId, { id: newId(), moduleId, title, takenOn: input.takenOn }, opts.now());
    if (row === null) {
      emit({ event: "material.drop", outcome: "rejected", code: "not_found" }, started);
      return fail("not_found");
    }
    emit({ event: "material.drop", outcome: "ok", files: 0 }, started);
    return ok(toDropView(row, []));
  }

  /** Like `list`: ownership is enough, so a student who left the module still sees their classes. Null when there are none and they are not enrolled. */
  async function listDrops(userId: string, moduleId: string): Promise<DropView[] | null> {
    const drops = await listClassDrops(db, userId, moduleId);
    if (drops.length === 0) return (await isEnrolledInModule(db, userId, moduleId)) ? [] : null;
    const statuses = new Map<string, MaterialStatus[]>();
    for (const u of await listDropUploads(db, userId, drops.map((d) => d.id))) {
      if (u.dropId !== null) statuses.set(u.dropId, [...(statuses.get(u.dropId) ?? []), u.status]);
    }
    return drops.map((d) => toDropView(d, statuses.get(d.id) ?? []));
  }

  async function getDrop(userId: string, dropId: string): Promise<{ drop: DropView; uploads: MaterialView[] } | null> {
    const row = await getClassDrop(db, userId, dropId);
    if (row === null) return null;
    const now = opts.now();
    const uploads = (await listDropUploads(db, userId, [dropId])).map((u) => toView(u, now));
    return { drop: toDropView(row, uploads.map((u) => u.status)), uploads };
  }

  /** A drop's page: files, and what the analysis found. Null when the drop is not the student's. */
  async function getDropSummary(userId: string, dropId: string): Promise<DropSummary | null> {
    const found = await getDrop(userId, dropId);
    const analysis = found === null ? null : await getDropAnalysis(db, userId, dropId);
    if (found === null || analysis === null) return null;
    return {
      drop: found.drop,
      files: found.uploads.map((u) => ({ id: u.id, fileName: u.fileName, status: u.status })),
      analysed: analysis.analysedAt !== null,
      covered: analysis.concepts.filter((c) => c.role === "covered").map((c) => ({ conceptId: c.conceptId, name: c.name, chunkCount: c.chunkCount })),
      assumed: analysis.concepts.filter((c) => c.role === "assumed").map((c) => ({ conceptId: c.conceptId, name: c.name })),
      topics: analysis.topics.map((t) => ({ id: t.id, name: t.name, description: t.description, status: t.status, conceptId: t.conceptId, passageCount: t.chunkCount })),
    };
  }

  /** What to study next from one class (CD-006): code orders it from recorded facts, no model is asked. Null when the drop is not the student's. */
  async function getDropQueue(userId: string, dropId: string): Promise<DropQueue | null> {
    const analysis = await getDropAnalysis(db, userId, dropId);
    if (analysis === null) return null;
    const extras = await listAcceptedDropTopics(db, userId, dropId);
    const named = (role: "covered" | "assumed") => analysis.concepts.filter((c) => c.role === role).map((c) => ({ conceptId: c.conceptId, name: c.name }));
    const shared = analysis.concepts.map((c) => c.conceptId);
    const [prerequisites, mastery] = await Promise.all([listPrerequisitesOf(db, shared), listMasteryStates(db, userId, [...shared, ...extras.map((e) => e.conceptId)])]);
    return buildDropQueue({ assumed: named("assumed"), covered: named("covered"), extras, prerequisites, mastery });
  }

  /** How many of the newest classes Today looks through for one with something left to learn. */
  const RECENT_DROPS_CONSIDERED = 5;

  /** The newest ready class that still has something to learn, with its next step; null when there is none. */
  async function getNextDropStep(userId: string): Promise<DropStep | null> {
    for (const drop of await listRecentReadyDrops(db, userId, RECENT_DROPS_CONSIDERED)) {
      const queue = await getDropQueue(userId, drop.id);
      if (queue !== null && queue.next !== null) return { dropId: drop.id, moduleId: drop.moduleId, title: drop.title, next: { conceptId: queue.next.conceptId, name: queue.next.name, kind: queue.next.kind } };
    }
    return null;
  }

  /** Accept or dismiss a proposed topic. The drop's id comes back so the caller can refresh its page; null when it is not the student's or already decided. */
  async function decideTopic(userId: string, topicId: string, status: "accepted" | "dismissed"): Promise<{ dropId: string } | null> {
    const owner = await getDropTopicOwnerDrop(db, userId, topicId);
    if (owner === null || !(await setDropTopicStatus(db, userId, topicId, status))) return null;
    return owner;
  }
  /**
   * Accepting turns the topic into a concept in the student's private overlay (D-42), capped per day because each
   * one costs question-writing later. Accepting twice returns the same concept.
   */
  async function acceptTopic(userId: string, topicId: string): Promise<MaterialResult<{ dropId: string; conceptId: string }>> {
    const accepted = await acceptDropTopic(db, userId, topicId, opts.now());
    if (accepted.ok) return ok({ dropId: accepted.dropId, conceptId: accepted.conceptId });
    const code: MaterialErrorCode = accepted.code === "daily_cap" ? "topic_limit" : "not_found";
    return { ok: false, error: { code, message: materialMessage(code) } };
  }
  const dismissTopic = (userId: string, topicId: string) => decideTopic(userId, topicId, "dismissed");

  /**
   * Adds a picture, document or pasted text to a class. A picture the student already has in this module (same bytes
   * once metadata is stripped) costs nothing: in the same drop it is returned as it is; in another drop the new upload
   * copies the earlier reading, so every drop holds all of its pictures.
   */
  async function addToDrop(userId: string, dropId: string, item: DropItem): Promise<MaterialResult<{ upload: MaterialView; duplicate: boolean }>> {
    const started = opts.now().getTime();
    const drop = await getClassDrop(db, userId, dropId);
    const moduleId = drop?.moduleId ?? "";
    const isText = "text" in item;
    const bytes = isText ? new TextEncoder().encode(item.text) : item.file.bytes;
    const kind: MaterialKind = "notes";
    const reject = (code: MaterialErrorCode, mimeType?: string): MaterialResult<never> => {
      emit({ event: "material.upload", ...(mimeType === undefined ? {} : { mimeType }), sizeBytes: bytes.length, kind, outcome: "rejected", code }, started);
      return fail(code);
    };
    if (drop === null || !(await isEnrolledInModule(db, userId, moduleId))) return reject("not_found");
    if (isText ? item.text.trim() === "" : bytes.length === 0) return reject("empty_file");
    if (bytes.length > limits.maxFileBytes) return reject("too_large");
    const mime: StoredMime | null = isText ? TEXT_MIME : sniffMime(bytes);
    if (mime === null) return reject("unsupported_type");

    let stored = bytes;
    if (mime !== TEXT_MIME && isImageMime(mime)) {
      try {
        stored = stripImageMetadata(bytes, mime);
      } catch (error) {
        if (error instanceof MetadataStripError) return reject("unreadable", mime);
        throw error;
      }
    }
    // Only pictures are compared: two pastes of the same text are the student's choice.
    const contentHash = mime !== TEXT_MIME && isImageMime(mime) ? createHash("sha256").update(stored).digest("hex") : undefined;
    const earlier = contentHash === undefined ? null : await findUploadByContentHash(db, userId, moduleId, contentHash);
    // A failed or unfinished earlier reading is no use to copy, so that picture is read again like a new one.
    const same = earlier !== null && earlier.status === "ready" ? earlier : null;
    if (same !== null && same.dropId === dropId) {
      emit({ event: "material.drop", outcome: "ok", code: "duplicate" }, started);
      return ok({ upload: toView(same, opts.now()), duplicate: true });
    }
    if ((await listDropUploads(db, userId, [dropId])).length >= MAX_DROP_FILES) return reject("drop_full", mime);
    if (same === null && !(await reserveMaterialUpload(db, userId, bytes.length, limits, opts.now()))) return reject("daily_limit", mime);

    let touched = false;
    try {
      const id = newId();
      const key = materialKey(userId, id);
      try {
        await store.put(key, stored, { contentType: mime });
      } catch {
        return reject("storage_unavailable", mime);
      }
      // The drop is busy from here until the file has settled.
      touched = true;
      await setClassDropStatus(db, userId, dropId, "processing", opts.now());
      // Place and cap are decided under the drop's lock, so files added together cannot share a place or pass the cap.
      const row = await addUploadToDrop(
        db,
        userId,
        dropId,
        MAX_DROP_FILES,
        {
          id,
          kind,
          moduleId,
          fileName: isText ? PASTED_NAME : displayName(item.file.name),
          mimeType: mime,
          sizeBytes: stored.length,
          storageKey: key,
          ...(contentHash === undefined ? {} : { contentHash }),
        },
        opts.now(),
      );
      if (row === "full") {
        await store.delete(key);
        return reject("drop_full", mime);
      }
      if (row === null) {
        await store.delete(key);
        return reject("not_found", mime);
      }
      if (same === null) return ok({ upload: await process(userId, row, { moduleId }, mime, stored, started), duplicate: false });
      // Its own stored copy and its own rows: deleting one drop must never take the other's file or passages.
      const copied = await copyUploadChunks(db, userId, same.id, row.id, moduleId);
      await updateMaterialUpload(
        db,
        userId,
        row.id,
        { status: "ready", extraction: toView(same, opts.now()).extraction, noteCode: same.noteCode, chunkCount: copied.chunks, mappedChunkCount: copied.mapped },
        opts.now(),
      );
      emit({ event: "material.upload", mimeType: mime, sizeBytes: stored.length, kind, outcome: "ready", code: "duplicate", chunks: copied.chunks, mappedChunks: copied.mapped, modelCalls: 0 }, started);
      const fresh = await getMaterialUpload(db, userId, row.id);
      return ok({ upload: toView(fresh ?? row, opts.now()), duplicate: true });
    } finally {
      if (touched) await settleDrop(userId, dropId, moduleId);
    }
  }

  /** Recomputes the drop's status and announces a change to ready. A failing hook is recorded and swallowed. */
  async function settleDrop(userId: string, dropId: string, moduleId: string): Promise<void> {
    const now = opts.now();
    const result = await refreshClassDropStatus(db, userId, dropId, new Date(now.getTime() - STALE_PROCESSING_MS), now);
    if (!result.changed || result.status !== "ready") return;
    const started = now.getTime();
    try {
      await opts.onDropReady?.({ userId, dropId, moduleId });
    } catch (error) {
      emit({ event: "material.drop", outcome: "failed", code: error instanceof Error ? error.name : "error" }, started);
    }
  }

  /** Stored files first; a file that cannot be deleted keeps the whole drop, so the delete can be retried. */
  async function deleteDrop(userId: string, dropId: string): Promise<MaterialResult<null>> {
    const started = opts.now().getTime();
    const row = await getClassDrop(db, userId, dropId);
    if (row === null) return fail("not_found");
    const uploads = await listDropUploads(db, userId, [dropId]);
    try {
      for (const u of uploads) await store.delete(u.storageKey);
    } catch {
      emit({ event: "material.drop", outcome: "failed", code: "storage_unavailable", files: uploads.length }, started);
      return fail("storage_unavailable");
    }
    await runOnDelete(userId, uploads.map((u) => ({ id: u.id, kind: u.kind, courseId: u.courseId, moduleId: u.moduleId })));
    await deleteClassDrop(db, userId, dropId, opts.now());
    emit({ event: "material.drop", outcome: "ok", files: uploads.length }, started);
    return ok(null);
  }

  return {
    createDrop,
    addToDrop,
    listDrops,
    getDrop,
    getDropSummary,
    getDropQueue,
    getNextDropStep,
    acceptTopic,
    dismissTopic,
    deleteDrop,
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
