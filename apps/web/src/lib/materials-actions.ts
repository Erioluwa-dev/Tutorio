import { materialMessage, MATERIAL_LIMITS, type MaterialsService } from "@tutorio/learning";
import { z } from "zod";
import type { Outcome } from "./learning-actions";

const id = z.string().trim().min(1).max(200);

const INVALID = "Please choose a file and try again.";

/** Reads a browser `File` only after its declared size is known to be within the limit. */
export async function uploadMaterialFlow(
  materials: MaterialsService,
  userId: string,
  raw: { courseId: unknown; file: unknown },
): Promise<Outcome<null>> {
  const courseId = id.safeParse(raw.courseId);
  const file = raw.file;
  if (!courseId.success || !(file instanceof File)) return { ok: false, message: INVALID };
  if (file.size === 0) return { ok: false, message: materialMessage("empty_file") };
  if (file.size > MATERIAL_LIMITS.maxFileBytes) return { ok: false, message: materialMessage("too_large") };
  const result = await materials.uploadMaterial(userId, courseId.data, { name: file.name, bytes: new Uint8Array(await file.arrayBuffer()) });
  if (!result.ok) return { ok: false, message: result.error.message };
  if (result.value.status === "failed") return { ok: false, message: materialMessage(result.value.noteCode ?? "processing_failed") };
  return { ok: true, value: null };
}

export async function deleteMaterialFlow(materials: MaterialsService, userId: string, uploadId: unknown): Promise<Outcome<null>> {
  const parsed = id.safeParse(uploadId);
  if (!parsed.success) return { ok: false, message: INVALID };
  const result = await materials.deleteMaterial(userId, parsed.data);
  return result.ok ? { ok: true, value: null } : { ok: false, message: result.error.message };
}
