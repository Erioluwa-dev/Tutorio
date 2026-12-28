import { DEFAULT_MATERIAL_KIND, isMaterialKind, type MaterialKind } from "@tutorio/core";
import { materialMessage, MATERIAL_LIMITS, type MaterialsService } from "@tutorio/learning";
import { z } from "zod";
import { checkPastedImageBytes } from "./pasted-file";
import type { Outcome } from "./learning-actions";

const id = z.string().trim().min(1).max(200);

const INVALID = "Please choose a file and try again.";
const NOT_AN_IMAGE = "That paste was not a PNG, JPEG or WebP picture. Try copying the picture again, or choose a file.";
const INVALID_KIND = "Please choose what kind of file this is.";

/** A missing kind means the default (notes); a present but unknown one is refused rather than guessed. */
function parseKind(raw: unknown): MaterialKind | null {
  if (raw === undefined || raw === null || raw === "") return DEFAULT_MATERIAL_KIND;
  return isMaterialKind(raw) ? raw : null;
}

type UploadTarget = { courseId: unknown } | { moduleId: unknown };

/** Reads a browser `File` only after its declared size is known to be within the limit. */
async function uploadFlow(materials: MaterialsService, userId: string, target: UploadTarget, rawFile: unknown, rawKind: unknown, pasted: boolean): Promise<Outcome<null>> {
  const owner = id.safeParse("courseId" in target ? target.courseId : target.moduleId);
  const kind = parseKind(rawKind);
  if (!owner.success || !(rawFile instanceof File)) return { ok: false, message: INVALID };
  if (kind === null) return { ok: false, message: INVALID_KIND };
  const file = rawFile;
  if (file.size === 0) return { ok: false, message: materialMessage("empty_file") };
  if (file.size > MATERIAL_LIMITS.maxFileBytes) return { ok: false, message: materialMessage("too_large") };
  const upload = { name: file.name, bytes: new Uint8Array(await file.arrayBuffer()) };
  // A paste claims to be a picture; the frontend is not trusted, so the bytes must say so too. The service then sniffs and strips metadata for every upload.
  if (pasted && checkPastedImageBytes(upload.bytes) === null) return { ok: false, message: NOT_AN_IMAGE };
  const result =
    "courseId" in target
      ? await materials.uploadMaterial(userId, owner.data, upload, { kind })
      : await materials.uploadModuleMaterial(userId, owner.data, upload, { kind });
  if (!result.ok) return { ok: false, message: result.error.message };
  if (result.value.status === "failed") return { ok: false, message: materialMessage(result.value.noteCode ?? "processing_failed") };
  return { ok: true, value: null };
}

export function uploadMaterialFlow(
  materials: MaterialsService,
  userId: string,
  raw: { courseId: unknown; file: unknown; kind?: unknown; pasted?: unknown },
): Promise<Outcome<null>> {
  return uploadFlow(materials, userId, { courseId: raw.courseId }, raw.file, raw.kind, raw.pasted === "1");
}

/** The service refuses a module the student is not enrolled in (not found), whatever the form says. */
export function uploadModuleMaterialFlow(
  materials: MaterialsService,
  userId: string,
  raw: { moduleId: unknown; file: unknown; kind?: unknown; pasted?: unknown },
): Promise<Outcome<null>> {
  return uploadFlow(materials, userId, { moduleId: raw.moduleId }, raw.file, raw.kind, raw.pasted === "1");
}

/** Reads a picture or scan again. The service checks ownership and eligibility and charges the daily upload quota. */
export async function rereadMaterialFlow(materials: MaterialsService, userId: string, uploadId: unknown): Promise<Outcome<null>> {
  const parsed = id.safeParse(uploadId);
  if (!parsed.success) return { ok: false, message: INVALID };
  const result = await materials.rereadMaterial(userId, parsed.data);
  return result.ok ? { ok: true, value: null } : { ok: false, message: result.error.message };
}

export async function deleteMaterialFlow(materials: MaterialsService, userId: string, uploadId: unknown): Promise<Outcome<null>> {
  const parsed = id.safeParse(uploadId);
  if (!parsed.success) return { ok: false, message: INVALID };
  const result = await materials.deleteMaterial(userId, parsed.data);
  return result.ok ? { ok: true, value: null } : { ok: false, message: result.error.message };
}
