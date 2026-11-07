import { and, asc, desc, eq, gt, inArray, sql } from "drizzle-orm";
import type { Db } from "../client";
import { concept, course, materialChunk, materialChunkConcept, materialUpload, materialUploadLog, user } from "../schema";
import { newId } from "./ids";

export type MaterialUploadRow = typeof materialUpload.$inferSelect;
type MaterialStatus = MaterialUploadRow["status"];

/** Every query here takes `userId` and filters on it: a row of another student is never returned, changed or deleted. */

export async function usageSince(db: Db, userId: string, since: Date): Promise<{ files: number; bytes: number }> {
  const [row] = await db
    .select({
      files: sql<number>`count(*)::int`,
      bytes: sql<number>`coalesce(sum(${materialUploadLog.sizeBytes}), 0)::bigint`.mapWith(Number),
    })
    .from(materialUploadLog)
    .where(and(eq(materialUploadLog.userId, userId), gt(materialUploadLog.createdAt, since)));
  return { files: row?.files ?? 0, bytes: row?.bytes ?? 0 };
}

/** Reserve before storage/model work. The user lock serializes requests across app processes. */
export async function reserveMaterialUpload(
  db: Db,
  userId: string,
  sizeBytes: number,
  limits: { maxFilesPerDay: number; maxBytesPerDay: number },
  now: Date,
): Promise<boolean> {
  return db.transaction(async (tx) => {
    const [owned] = await tx.select({ id: user.id }).from(user).where(eq(user.id, userId)).for("update");
    if (owned === undefined) return false;
    const used = await usageSince(tx, userId, new Date(now.getTime() - 24 * 60 * 60 * 1000));
    if (used.files + 1 > limits.maxFilesPerDay || used.bytes + sizeBytes > limits.maxBytesPerDay) return false;
    await tx.insert(materialUploadLog).values({ id: newId(), userId, sizeBytes, createdAt: now });
    return true;
  });
}

export interface NewMaterialUpload {
  id: string;
  courseId: string;
  fileName: string;
  mimeType: string;
  sizeBytes: number;
  storageKey: string;
}

/** Records a previously reserved upload. The course must belong to the user. */
export async function createMaterialUpload(db: Db, userId: string, input: NewMaterialUpload, now: Date): Promise<MaterialUploadRow | null> {
  const [owned] = await db.select({ id: course.id }).from(course).where(and(eq(course.id, input.courseId), eq(course.userId, userId)));
  if (owned === undefined) return null;
  const [row] = await db
    .insert(materialUpload)
    .values({ ...input, userId, status: "processing", createdAt: now, updatedAt: now })
    .returning();
  if (row === undefined) throw new Error("material upload insert returned no row");
  return row;
}

export async function getMaterialUpload(db: Db, userId: string, uploadId: string): Promise<MaterialUploadRow | null> {
  const [row] = await db
    .select()
    .from(materialUpload)
    .where(and(eq(materialUpload.id, uploadId), eq(materialUpload.userId, userId)));
  return row ?? null;
}

/** Newest first. */
export async function listMaterialUploads(db: Db, userId: string, courseId: string): Promise<MaterialUploadRow[]> {
  return db
    .select()
    .from(materialUpload)
    .where(and(eq(materialUpload.userId, userId), eq(materialUpload.courseId, courseId)))
    .orderBy(desc(materialUpload.createdAt), desc(materialUpload.id));
}

export async function listMaterialStorageKeys(db: Db, userId: string, courseId?: string): Promise<string[]> {
  const rows = await db
    .select({ key: materialUpload.storageKey })
    .from(materialUpload)
    .where(courseId === undefined ? eq(materialUpload.userId, userId) : and(eq(materialUpload.userId, userId), eq(materialUpload.courseId, courseId)));
  return rows.map((r) => r.key);
}

export interface MaterialUploadUpdate {
  status: MaterialStatus;
  noteCode?: string | null;
  extraction?: "text" | "ai" | null;
  chunkCount?: number;
  mappedChunkCount?: number;
}

export async function updateMaterialUpload(db: Db, userId: string, uploadId: string, patch: MaterialUploadUpdate, now: Date): Promise<boolean> {
  const rows = await db
    .update(materialUpload)
    .set({ ...patch, updatedAt: now })
    .where(and(eq(materialUpload.id, uploadId), eq(materialUpload.userId, userId)))
    .returning({ id: materialUpload.id });
  return rows.length > 0;
}

/** Deletes the upload; its chunks and concept links go with it (foreign keys). Returns the storage key to delete, or null if not the user's. */
export async function deleteMaterialUpload(db: Db, userId: string, uploadId: string): Promise<string | null> {
  const [row] = await db
    .delete(materialUpload)
    .where(and(eq(materialUpload.id, uploadId), eq(materialUpload.userId, userId)))
    .returning({ key: materialUpload.storageKey });
  return row?.key ?? null;
}

/** Deletes every upload of a user, or of one of their courses. Returns the storage keys of the removed files. */
export async function deleteMaterialUploads(db: Db, userId: string, courseId?: string): Promise<string[]> {
  const rows = await db
    .delete(materialUpload)
    .where(courseId === undefined ? eq(materialUpload.userId, userId) : and(eq(materialUpload.userId, userId), eq(materialUpload.courseId, courseId)))
    .returning({ key: materialUpload.storageKey });
  return rows.map((r) => r.key);
}

export interface NewMaterialChunk {
  id: string;
  position: number;
  text: string;
}

export async function insertMaterialChunks(db: Db, userId: string, uploadId: string, courseId: string, chunks: readonly NewMaterialChunk[]): Promise<void> {
  for (let i = 0; i < chunks.length; i += 200) {
    await db.insert(materialChunk).values(chunks.slice(i, i + 200).map((c) => ({ ...c, uploadId, userId, courseId })));
  }
}

export async function insertMaterialChunkConcepts(db: Db, userId: string, links: readonly { chunkId: string; conceptId: string }[]): Promise<void> {
  for (let i = 0; i < links.length; i += 500) {
    await db
      .insert(materialChunkConcept)
      .values(links.slice(i, i + 500).map((l) => ({ ...l, userId })))
      .onConflictDoNothing();
  }
}

export interface MaterialChunkRow {
  id: string;
  uploadId: string;
  position: number;
  text: string;
}

export async function listMaterialChunks(db: Db, userId: string, uploadId: string): Promise<MaterialChunkRow[]> {
  return db
    .select({ id: materialChunk.id, uploadId: materialChunk.uploadId, position: materialChunk.position, text: materialChunk.text })
    .from(materialChunk)
    .where(and(eq(materialChunk.userId, userId), eq(materialChunk.uploadId, uploadId)))
    .orderBy(asc(materialChunk.position));
}

export async function listChunkConceptIds(db: Db, userId: string, chunkIds: readonly string[]): Promise<Map<string, string[]>> {
  const out = new Map<string, string[]>();
  if (chunkIds.length === 0) return out;
  const rows = await db
    .select({ chunkId: materialChunkConcept.chunkId, conceptId: materialChunkConcept.conceptId })
    .from(materialChunkConcept)
    .where(and(eq(materialChunkConcept.userId, userId), inArray(materialChunkConcept.chunkId, [...chunkIds])))
    .orderBy(asc(materialChunkConcept.conceptId));
  for (const r of rows) out.set(r.chunkId, [...(out.get(r.chunkId) ?? []), r.conceptId]);
  return out;
}

/** The concepts of a course, only if the course belongs to the user (null otherwise). */
export async function listOwnedCourseConcepts(
  db: Db,
  userId: string,
  courseId: string,
): Promise<{ id: string; name: string; description: string }[] | null> {
  const [owned] = await db
    .select({ curriculumId: course.curriculumId })
    .from(course)
    .where(and(eq(course.id, courseId), eq(course.userId, userId)));
  if (owned === undefined) return null;
  return db
    .select({ id: concept.id, name: concept.name, description: concept.description })
    .from(concept)
    .where(eq(concept.curriculumId, owned.curriculumId))
    .orderBy(asc(concept.position));
}

export interface MaterialSearchHit {
  chunkId: string;
  uploadId: string;
  fileName: string;
  position: number;
  text: string;
  rank: number;
}

export interface MaterialSearchInput {
  userId: string;
  courseId: string;
  query: string;
  conceptId?: string | undefined;
  limit: number;
}

/**
 * Full-text search over one student's chunks in one course. `websearch_to_tsquery` accepts any user text without
 * raising syntax errors. The owner filter is part of the query itself, so there is no way to reach another student's rows.
 */
export async function searchMaterialChunks(db: Db, input: MaterialSearchInput): Promise<MaterialSearchHit[]> {
  const tsquery = sql`websearch_to_tsquery('english', ${input.query})`;
  const rank = sql<number>`ts_rank_cd(${materialChunk.search}, ${tsquery})`.mapWith(Number);
  const conceptFilter =
    input.conceptId === undefined
      ? undefined
      : sql`exists (select 1 from ${materialChunkConcept} where ${materialChunkConcept.chunkId} = ${materialChunk.id} and ${materialChunkConcept.userId} = ${input.userId} and ${materialChunkConcept.conceptId} = ${input.conceptId})`;
  const rows = await db
    .select({
      chunkId: materialChunk.id,
      uploadId: materialChunk.uploadId,
      fileName: materialUpload.fileName,
      position: materialChunk.position,
      text: materialChunk.text,
      rank,
    })
    .from(materialChunk)
    .innerJoin(materialUpload, eq(materialUpload.id, materialChunk.uploadId))
    .where(
      and(
        eq(materialChunk.userId, input.userId),
        eq(materialUpload.userId, input.userId),
        eq(materialChunk.courseId, input.courseId),
        eq(materialUpload.status, "ready"),
        sql`${materialChunk.search} @@ ${tsquery}`,
        conceptFilter,
      ),
    )
    .orderBy(desc(rank), asc(materialChunk.uploadId), asc(materialChunk.position))
    .limit(input.limit);
  return rows;
}
