import { NOT_LEGIBLE_MESSAGE, WORKING_PHOTO_LIMITS, workingPhotoMessage, type WorkingPhotoErrorCode, type WorkingPhotoService } from "@tutorio/learning";
import { z } from "zod";
import { signedOutMessage, type SessionLike } from "./learning-actions";

/** What the browser receives. `message` is set when there is nothing to fill in. */
export type WorkingPhotoResponse = { lines: string[]; legible: boolean; message?: string } | { error: string };

const sessionIdSchema = z.string().trim().min(1).max(200);

/** Room for the multipart envelope around a file at the size limit. */
const ENVELOPE_BYTES = 64 * 1024;

const STATUS: Record<WorkingPhotoErrorCode, number> = {
  not_found: 404,
  empty_file: 400,
  too_large: 413,
  unsupported_type: 415,
  unreadable: 422,
  daily_limit: 429,
  unavailable: 503,
};

function reply(status: number, body: WorkingPhotoResponse): Response {
  return Response.json(body, { status, headers: { "cache-control": "no-store" } });
}

export interface WorkingPhotoDeps {
  photos: WorkingPhotoService;
  getSession: () => Promise<SessionLike | null>;
}

/**
 * Authenticates like the server actions (the user id comes only from the server-side session), then hands the photo
 * to the service, which checks that the session is the student's own before anything reaches a model. The photo is
 * read into memory for this request only; nothing here writes it anywhere, and nothing here logs it.
 */
export async function workingPhotoFlow(deps: WorkingPhotoDeps, sessionId: unknown, request: Pick<Request, "headers" | "formData">): Promise<Response> {
  const session = await deps.getSession();
  if (session === null) return reply(401, { error: signedOutMessage });
  const sid = sessionIdSchema.safeParse(sessionId);
  if (!sid.success) return reply(404, { error: workingPhotoMessage("not_found") });

  // Refuse an obviously oversized body before reading any of it.
  const declared = Number(request.headers.get("content-length") ?? "");
  if (Number.isFinite(declared) && declared > WORKING_PHOTO_LIMITS.maxBytes + ENVELOPE_BYTES) {
    return reply(413, { error: workingPhotoMessage("too_large") });
  }

  let file: unknown;
  try {
    file = (await request.formData()).get("photo");
  } catch {
    return reply(400, { error: workingPhotoMessage("unreadable") });
  }
  if (!(file instanceof File)) return reply(400, { error: workingPhotoMessage("empty_file") });
  if (file.size > WORKING_PHOTO_LIMITS.maxBytes) return reply(413, { error: workingPhotoMessage("too_large") });

  try {
    const result = await deps.photos.transcribeWorkingPhoto(session.user.id, sid.data, new Uint8Array(await file.arrayBuffer()));
    if (!result.ok) return reply(STATUS[result.error.code], { error: result.error.message });
    return reply(200, result.value.legible ? result.value : { ...result.value, message: NOT_LEGIBLE_MESSAGE });
  } catch {
    // Never forward internals.
    return reply(500, { error: "Something went wrong. Please try again." });
  }
}
