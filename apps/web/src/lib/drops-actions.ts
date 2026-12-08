import { materialMessage, MATERIAL_LIMITS, type DropNotesService, type MaterialsService } from "@tutorio/learning";
import { z } from "zod";
import { checkPastedImageBytes } from "./pasted-file";
import type { Outcome } from "./learning-actions";

const id = z.string().trim().min(1).max(200);

const INVALID = "Please check the class details and try again.";
const INVALID_FILE = "Please choose a picture and try again.";
const NOT_AN_IMAGE = "That paste was not a PNG, JPEG or WebP picture. Try copying the picture again, or choose a file.";

/** What the client needs after one file: whether it was already in the class (nothing was charged). */
export interface DropFileResult {
  duplicate: boolean;
}

export async function createDropFlow(
  materials: MaterialsService,
  userId: string,
  raw: { moduleId: unknown; title: unknown; takenOn: unknown },
): Promise<Outcome<{ dropId: string }>> {
  const moduleId = id.safeParse(raw.moduleId);
  if (!moduleId.success || typeof raw.title !== "string" || typeof raw.takenOn !== "string") return { ok: false, message: INVALID };
  // The service trims and validates the title and date; its message is the student-facing one.
  const result = await materials.createDrop(userId, moduleId.data, { title: raw.title, takenOn: raw.takenOn });
  return result.ok ? { ok: true, value: { dropId: result.value.id } } : { ok: false, message: result.error.message };
}

/** A failed reading leaves a row behind; it is removed so a retry of the same picture does not fill the class with dead files. */
async function result(materials: MaterialsService, userId: string, added: Awaited<ReturnType<MaterialsService["addToDrop"]>>): Promise<Outcome<DropFileResult>> {
  if (!added.ok) return { ok: false, message: added.error.message };
  if (added.value.upload.status === "failed") {
    await materials.deleteMaterial(userId, added.value.upload.id);
    return { ok: false, message: materialMessage(added.value.upload.noteCode ?? "processing_failed") };
  }
  return { ok: true, value: { duplicate: added.value.duplicate } };
}

/** Reads a browser `File` only after its declared size is known to be within the limit; the service checks again. */
export async function addDropFileFlow(
  materials: MaterialsService,
  userId: string,
  raw: { dropId: unknown; file: unknown; pasted?: unknown },
): Promise<Outcome<DropFileResult>> {
  const dropId = id.safeParse(raw.dropId);
  if (!dropId.success || !(raw.file instanceof File)) return { ok: false, message: INVALID_FILE };
  const file = raw.file;
  if (file.size === 0) return { ok: false, message: materialMessage("empty_file") };
  if (file.size > MATERIAL_LIMITS.maxFileBytes) return { ok: false, message: materialMessage("too_large") };
  const bytes = new Uint8Array(await file.arrayBuffer());
  // A paste claims to be a picture; the frontend is not trusted, so the bytes must say so too.
  if (raw.pasted === "1" && checkPastedImageBytes(bytes) === null) return { ok: false, message: NOT_AN_IMAGE };
  return result(materials, userId, await materials.addToDrop(userId, dropId.data, { file: { name: file.name, bytes } }));
}

/** Pasted text in a class is notes: it is stored as plain text and never goes to the outline parser. */
export async function addDropTextFlow(materials: MaterialsService, userId: string, raw: { dropId: unknown; text: unknown }): Promise<Outcome<DropFileResult>> {
  const dropId = id.safeParse(raw.dropId);
  if (!dropId.success || typeof raw.text !== "string") return { ok: false, message: INVALID };
  if (raw.text.trim() === "") return { ok: false, message: materialMessage("empty_file") };
  if (new TextEncoder().encode(raw.text).length > MATERIAL_LIMITS.maxFileBytes) return { ok: false, message: materialMessage("too_large") };
  return result(materials, userId, await materials.addToDrop(userId, dropId.data, { text: raw.text }));
}

export async function deleteDropFlow(materials: MaterialsService, userId: string, dropId: unknown): Promise<Outcome<null>> {
  const parsed = id.safeParse(dropId);
  if (!parsed.success) return { ok: false, message: INVALID };
  const deleted = await materials.deleteDrop(userId, parsed.data);
  return deleted.ok ? { ok: true, value: null } : { ok: false, message: deleted.error.message };
}

const GONE = "That topic is no longer waiting for an answer.";

/** Accept or dismiss one proposed topic. A topic that is not the student's, or already decided, reads as gone. */
export async function decideTopicFlow(
  materials: MaterialsService,
  userId: string,
  raw: { topicId: unknown; decision: unknown },
): Promise<Outcome<{ dropId: string }>> {
  const topicId = id.safeParse(raw.topicId);
  if (!topicId.success || (raw.decision !== "accept" && raw.decision !== "dismiss")) return { ok: false, message: INVALID };
  if (raw.decision === "accept") {
    const accepted = await materials.acceptTopic(userId, topicId.data);
    // The cap message ("5 topics today") is the one a student can act on; not_found keeps the generic wording below.
    if (accepted.ok) return { ok: true, value: { dropId: accepted.value.dropId } };
    return { ok: false, message: accepted.error.code === "topic_limit" ? accepted.error.message : GONE };
  }
  const decided = await materials.dismissTopic(userId, topicId.data);
  return decided === null ? { ok: false, message: GONE } : { ok: true, value: decided };
}

const NOTES_UNAVAILABLE = "We couldn't start the class notes. Please try again.";

/** Asks for class notes. A class that is not the student's reads as gone; "not analysed yet" keeps the service's own wording. */
export async function requestDropNotesFlow(notes: Pick<DropNotesService, "request">, userId: string, raw: { dropId: unknown }): Promise<Outcome<{ jobId: string }>> {
  const dropId = id.safeParse(raw.dropId);
  if (!dropId.success) return { ok: false, message: INVALID };
  const result = await notes.request(userId, dropId.data);
  if (result.ok) return { ok: true, value: { jobId: result.value.jobId } };
  if (result.error.code === "not_found") return { ok: false, message: "That class is no longer here." };
  return { ok: false, message: result.error.code === "invalid_input" ? result.error.message : NOTES_UNAVAILABLE };
}

/** The Markdown download for one class's notes. Another student's class and a class with no notes both read as 404. */
export async function dropNotesExport(notes: Pick<DropNotesService, "exportMarkdown">, userId: string, dropId: string): Promise<Response> {
  const result = await notes.exportMarkdown(userId, dropId);
  if (!result.ok) return new Response("Class notes not found.", { status: 404 });
  return new Response(result.value.markdown, {
    headers: {
      "Content-Type": "text/markdown; charset=utf-8",
      "Content-Disposition": 'attachment; filename="class-notes.md"',
      "Cache-Control": "private, no-store",
    },
  });
}
