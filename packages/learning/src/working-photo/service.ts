import { countUserAgentTraces, getSession, insertAgentRun, type Db } from "@tutorio/db";
import type { RunBuffer } from "../env";
import type { LlmGateway } from "../types";
import { MATERIAL_LIMITS } from "../materials/limits";
import { MetadataStripError, stripImageMetadata } from "../materials/strip-metadata";
import { IMAGE_MIME_TYPES, sniffMime } from "../materials/sniff";
import { sanitizeLines, workingPhotoPrompt, WorkingTranscriptSchema } from "./prompts";

export const WORKING_PHOTO_ROLE = "working.transcribe";

export const WORKING_PHOTO_LIMITS = {
  /** Same per-file limit as uploaded notes (docs/07). */
  maxBytes: MATERIAL_LIMITS.maxFileBytes,
  /** Transcriptions per student in the last 24 hours. */
  maxPerDay: 30,
} as const;

export type WorkingPhotoErrorCode =
  | "not_found"
  | "empty_file"
  | "too_large"
  | "unsupported_type"
  | "unreadable"
  | "daily_limit"
  | "unavailable";

const MESSAGES: Record<WorkingPhotoErrorCode, string> = {
  not_found: "We could not find that question. Reload the page and try again.",
  empty_file: "That photo is empty. Take it again or choose a different one.",
  too_large: "That photo is larger than 10 MB. Try a smaller one.",
  unsupported_type: "We can read PNG, JPEG, WebP and HEIC photos. That file looks like a different type, whatever its name says.",
  unreadable: "We could not read that photo. It may be damaged. Try taking it again.",
  daily_limit: "You've reached today's limit for photos of working. You can type your working instead, or try again tomorrow.",
  unavailable: "Reading photos is not available right now. You can type your working instead.",
};

export const NOT_LEGIBLE_MESSAGE = "We could not read any working in that photo. Try again in better light and with the page flat, or type it instead.";

export function workingPhotoMessage(code: WorkingPhotoErrorCode): string {
  return MESSAGES[code];
}

/** Shown before the student chooses a photo (docs/07: faces, names and ID documents). */
export const WORKING_PHOTO_NOTICE =
  "Photograph only your written working. Leave out faces, names and ID documents. We read the photo to type it out for you, " +
  "remove location and camera details, and do not keep the photo.";

export const WORKING_PHOTO_CHECK_NOTE = "Check this matches your working before you submit.";

export type WorkingPhotoResult =
  | { ok: true; value: { lines: string[]; legible: boolean } }
  | { ok: false; error: { code: WorkingPhotoErrorCode; message: string } };

/** Type, size, outcome and timing only. Never the image, the transcript or the file name. */
export interface WorkingPhotoEvent {
  event: "working_photo.transcribe";
  mimeType?: string;
  sizeBytes: number;
  outcome: "ok" | "illegible" | "rejected" | "unavailable";
  code?: WorkingPhotoErrorCode;
  ms: number;
}

export interface WorkingPhotoServiceOptions {
  db: Db;
  gateway: LlmGateway;
  now: () => Date;
  newId?: () => string;
  runs?: RunBuffer;
  limits?: Partial<{ maxBytes: number; maxPerDay: number }>;
  onEvent?: (event: WorkingPhotoEvent) => void;
}

const DAY_MS = 24 * 60 * 60 * 1000;

export type WorkingPhotoService = ReturnType<typeof createWorkingPhotoService>;

export function createWorkingPhotoService(opts: WorkingPhotoServiceOptions) {
  const { db, gateway } = opts;
  const limits = { ...WORKING_PHOTO_LIMITS, ...opts.limits };
  const newId = opts.newId ?? ((): string => crypto.randomUUID());
  const emit = (event: Omit<WorkingPhotoEvent, "ms">, started: number): void => {
    try {
      opts.onEvent?.({ ...event, ms: opts.now().getTime() - started });
    } catch {
      /* telemetry must never break a request */
    }
  };

  /**
   * Turns a photo of handwritten working into lines of text. The image lives in memory for this call only: it is not
   * stored, not logged, and the model's output is returned but never written to agent_run.
   */
  async function transcribeWorkingPhoto(userId: string, sessionId: string, bytes: Uint8Array): Promise<WorkingPhotoResult> {
    const started = opts.now().getTime();
    const reject = (code: WorkingPhotoErrorCode, mimeType?: string): WorkingPhotoResult => {
      emit({ event: "working_photo.transcribe", ...(mimeType === undefined ? {} : { mimeType }), sizeBytes: bytes.length, outcome: "rejected", code }, started);
      return { ok: false, error: { code, message: MESSAGES[code] } };
    };

    // The session must be the student's own before anything else happens.
    if ((await getSession(db, userId, sessionId)) === null) return reject("not_found");
    if (bytes.length === 0) return reject("empty_file");
    if (bytes.length > limits.maxBytes) return reject("too_large");
    const mime = sniffMime(bytes);
    if (mime === null || !IMAGE_MIME_TYPES.includes(mime)) return reject("unsupported_type");

    const since = new Date(opts.now().getTime() - DAY_MS);
    if ((await countUserAgentTraces(db, userId, WORKING_PHOTO_ROLE, since)) >= limits.maxPerDay) return reject("daily_limit", mime);

    let stripped: Uint8Array;
    try {
      stripped = stripImageMetadata(bytes, mime);
    } catch (error) {
      if (error instanceof MetadataStripError) return reject("unreadable", mime);
      throw error;
    }

    const prompt = workingPhotoPrompt();
    const traceId = newId();
    const res = await gateway.call({
      // The fast tier has image-capable targets; the gateway skips any target without the capability.
      tier: "fast",
      role: WORKING_PHOTO_ROLE,
      system: prompt.system,
      user: prompt.user,
      schema: WorkingTranscriptSchema,
      traceId,
      attachments: [{ kind: "image", mimeType: mime, data: Buffer.from(stripped).toString("base64"), name: "working" }],
    });

    const buffered = opts.runs?.take(traceId) ?? [];
    const records = buffered.length > 0 ? buffered : res.ok ? [res.run] : res.runs;
    for (const r of records) {
      try {
        // No `output` and no input reference: only who, which provider and how it went.
        await insertAgentRun(db, {
          sessionId: null,
          userId,
          traceId,
          role: r.role,
          tier: r.tier,
          provider: r.provider,
          model: r.model,
          status: r.status,
          latencyMs: r.latencyMs,
          tokensIn: r.tokensIn,
          tokensOut: r.tokensOut,
          costEstimate: r.costEstimate,
        });
      } catch {
        /* telemetry must never break a request */
      }
    }

    if (!res.ok) {
      emit({ event: "working_photo.transcribe", mimeType: mime, sizeBytes: bytes.length, outcome: "unavailable", code: "unavailable" }, started);
      return { ok: false, error: { code: "unavailable", message: MESSAGES.unavailable } };
    }
    const lines = res.output.legible ? sanitizeLines(res.output.lines) : [];
    const legible = lines.length > 0;
    emit({ event: "working_photo.transcribe", mimeType: mime, sizeBytes: bytes.length, outcome: legible ? "ok" : "illegible" }, started);
    return { ok: true, value: { lines, legible } };
  }

  return { transcribeWorkingPhoto };
}
