import { and, asc, desc, eq, gt, inArray, isNull, sql } from "drizzle-orm";
import type { Db } from "../client";
import { classDrop, concept, course, materialChunk, materialChunkConcept, materialUpload, materialUploadLog, moduleEnrolment, type MaterialChunkOrigin } from "../schema";
import { newId } from "./ids";
import { clearExtractedUploadRunOutput, withdrawKeyEvidence } from "./keys";
import { lockModuleRowsTx } from "./modules";
import { releaseUploadItems } from "./past-questions";
import { reserveRollingQuota } from "./quota";

export type MaterialUploadRow = typeof materialUpload.$inferSelect;
type MaterialStatus = MaterialUploadRow["status"];
export type MaterialKindValue = MaterialUploadRow["kind"];

/** An upload belongs to exactly one of a topic course or a university module (the database enforces it too). */
export type MaterialOwner = { courseId: string } | { moduleId: string };

const ownerOfUpload = (owner: MaterialOwner) => ("courseId" in owner ? eq(materialUpload.courseId, owner.courseId) : eq(materialUpload.moduleId, owner.moduleId));
const ownerOfChunk = (owner: MaterialOwner) => ("courseId" in owner ? eq(materialChunk.courseId, owner.courseId) : eq(materialChunk.moduleId, owner.moduleId));
const ownerColumns = (owner: MaterialOwner) => ("courseId" in owner ? { courseId: owner.courseId, moduleId: null } : { courseId: null, moduleId: owner.moduleId });

/** How many files the student has in each module (modules with none are absent). Counts own rows only. */
export async function countModuleUploads(db: Db, userId: string): Promise<Map<string, number>> {
  const rows = await db
    .select({ moduleId: materialUpload.moduleId, n: sql<number>`count(*)::int` })
    .from(materialUpload)
    .where(and(eq(materialUpload.userId, userId), sql`${materialUpload.moduleId} is not null`))
    .groupBy(materialUpload.moduleId);
  const out = new Map<string, number>();
  for (const r of rows) if (r.moduleId !== null) out.set(r.moduleId, r.n);
  return out;
}

/** Adding to a module needs enrolment. Seeing and deleting one's own files needs only ownership. */
export async function isEnrolledInModule(db: Db, userId: string, moduleId: string): Promise<boolean> {
  const [row] = await db
    .select({ id: moduleEnrolment.id })
    .from(moduleEnrolment)
    .where(and(eq(moduleEnrolment.userId, userId), eq(moduleEnrolment.moduleId, moduleId)));
  return row !== undefined;
}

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
  const since = new Date(now.getTime() - 24 * 60 * 60 * 1000);
  return reserveRollingQuota(db, userId, {
    hasRoom: async (tx) => {
      const used = await usageSince(tx, userId, since);
      return used.files + 1 <= limits.maxFilesPerDay && used.bytes + sizeBytes <= limits.maxBytesPerDay;
    },
    record: async (tx) => {
      await tx.insert(materialUploadLog).values({ id: newId(), userId, sizeBytes, createdAt: now });
    },
  });
}

export type NewMaterialUpload = {
  id: string;
  kind: MaterialKindValue;
  fileName: string;
  mimeType: string;
  sizeBytes: number;
  storageKey: string;
  /** Only for a module upload: the class drop it joins (the student's own, in the same module), its place, and the picture's sha256. */
  dropId?: string;
  dropPosition?: number;
  contentHash?: string;
} & MaterialOwner;

/** Records a previously reserved upload. A course must belong to the user; a module must be one they are enrolled in. */
export async function createMaterialUpload(db: Db, userId: string, input: NewMaterialUpload, now: Date): Promise<MaterialUploadRow | null> {
  if ("courseId" in input) {
    const [owned] = await db.select({ id: course.id }).from(course).where(and(eq(course.id, input.courseId), eq(course.userId, userId)));
    if (owned === undefined) return null;
  } else if (!(await isEnrolledInModule(db, userId, input.moduleId))) {
    return null;
  }
  if (input.dropId !== undefined) {
    // A drop holds only its student's files of its own module.
    if (!("moduleId" in input)) return null;
    const [mine] = await db
      .select({ id: classDrop.id })
      .from(classDrop)
      .where(and(eq(classDrop.id, input.dropId), eq(classDrop.userId, userId), eq(classDrop.moduleId, input.moduleId)));
    if (mine === undefined) return null;
  }
  const [row] = await db
    .insert(materialUpload)
    .values({
      id: input.id,
      kind: input.kind,
      fileName: input.fileName,
      mimeType: input.mimeType,
      sizeBytes: input.sizeBytes,
      storageKey: input.storageKey,
      dropId: input.dropId ?? null,
      dropPosition: input.dropPosition ?? null,
      contentHash: input.contentHash ?? null,
      ...ownerColumns(input),
      userId,
      status: "processing",
      createdAt: now,
      updatedAt: now,
    })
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

/**
 * Newest first. `excludeDrops` leaves out class-drop files: they belong to their class's page, not a module's file list
 * (their passages are still searched and still ground notes).
 */
export async function listMaterialUploads(db: Db, userId: string, owner: MaterialOwner, options: { excludeDrops?: boolean } = {}): Promise<MaterialUploadRow[]> {
  return db
    .select()
    .from(materialUpload)
    .where(and(eq(materialUpload.userId, userId), ownerOfUpload(owner), options.excludeDrops === true ? isNull(materialUpload.dropId) : undefined))
    .orderBy(desc(materialUpload.createdAt), desc(materialUpload.id));
}

export async function listMaterialStorageKeys(db: Db, userId: string, owner?: MaterialOwner): Promise<string[]> {
  const rows = await db
    .select({ key: materialUpload.storageKey })
    .from(materialUpload)
    .where(owner === undefined ? eq(materialUpload.userId, userId) : and(eq(materialUpload.userId, userId), ownerOfUpload(owner)));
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
export async function deleteMaterialUpload(db: Db, userId: string, uploadId: string, now = new Date()): Promise<string | null> {
  const [key] = await deleteUploadsWhere(db, userId, eq(materialUpload.id, uploadId), now);
  return key ?? null;
}

/** Deletes every upload of a user, or of one of their courses or modules. Returns the storage keys of the removed files. */
export async function deleteMaterialUploads(db: Db, userId: string, owner?: MaterialOwner, now = new Date()): Promise<string[]> {
  return deleteUploadsWhere(db, userId, owner === undefined ? undefined : ownerOfUpload(owner), now);
}

/** Deletes the matching uploads of one user, with the key-evidence clean-up that past papers and mark schemes need. Returns their storage keys. */
export async function deleteUploadsWhere(db: Db, userId: string, scope: ReturnType<typeof and>, now: Date): Promise<string[]> {
  return db.transaction(async (tx) => {
    const uploads = await tx.select({ id: materialUpload.id, kind: materialUpload.kind, moduleId: materialUpload.moduleId })
      .from(materialUpload).where(and(eq(materialUpload.userId, userId), scope));
    if (uploads.length === 0) return [];
    const keyed = uploads.filter(({ kind }) => kind === "past_paper" || kind === "mark_scheme");
    await lockModuleRowsTx(tx, keyed.flatMap(({ moduleId }) => moduleId === null ? [] : [moduleId]));
    for (const upload of keyed) {
      if (upload.kind === "past_paper") await releaseUploadItems(tx, userId, upload.id, now);
      else {
        await withdrawKeyEvidence(tx, { uploadId: upload.id }, now);
        await clearExtractedUploadRunOutput(tx, upload.id);
      }
    }
    const removed = await tx.delete(materialUpload).where(and(
      eq(materialUpload.userId, userId), inArray(materialUpload.id, uploads.map(({ id }) => id)),
    )).returning({ key: materialUpload.storageKey });
    return removed.map(({ key }) => key);
  });
}

export interface NewMaterialChunk {
  id: string;
  position: number;
  text: string;
  /** Defaults to `text` (a text layer). */
  origin?: MaterialChunkOrigin;
}

/** Removes a student's passages for one upload (their concept links and page ranges go with them), so a re-read can replace them. */
export async function deleteMaterialChunks(db: Db, userId: string, uploadId: string): Promise<void> {
  await db.delete(materialChunk).where(and(eq(materialChunk.userId, userId), eq(materialChunk.uploadId, uploadId)));
}

export async function insertMaterialChunks(db: Db, userId: string, uploadId: string, owner: MaterialOwner, chunks: readonly NewMaterialChunk[]): Promise<void> {
  const columns = ownerColumns(owner);
  for (let i = 0; i < chunks.length; i += 200) {
    await db.insert(materialChunk).values(chunks.slice(i, i + 200).map((c) => ({ ...c, uploadId, userId, ...columns })));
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
  origin: MaterialChunkOrigin;
}

export async function listMaterialChunks(db: Db, userId: string, uploadId: string): Promise<MaterialChunkRow[]> {
  return db
    .select({ id: materialChunk.id, uploadId: materialChunk.uploadId, position: materialChunk.position, text: materialChunk.text, origin: materialChunk.origin })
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
  origin: MaterialChunkOrigin;
  rank: number;
}

export type MaterialSearchInput = {
  userId: string;
  query: string;
  /** Only chunks linked to this concept. Module uploads are unmapped until a module has a concept map (E-004). */
  conceptId?: string | undefined;
  /** Restrict to one kind, for example only past papers. */
  kind?: MaterialKindValue | undefined;
  limit: number;
} & MaterialOwner;

/**
 * Full-text search over one student's chunks in one course or module. `websearch_to_tsquery` accepts any user text without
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
      origin: materialChunk.origin,
      rank,
    })
    .from(materialChunk)
    .innerJoin(materialUpload, eq(materialUpload.id, materialChunk.uploadId))
    .where(
      and(
        eq(materialChunk.userId, input.userId),
        eq(materialUpload.userId, input.userId),
        ownerOfChunk(input),
        input.kind === undefined ? undefined : eq(materialUpload.kind, input.kind),
        eq(materialUpload.status, "ready"),
        sql`${materialChunk.search} @@ ${tsquery}`,
        conceptFilter,
      ),
    )
    .orderBy(desc(rank), asc(materialChunk.uploadId), asc(materialChunk.position))
    .limit(input.limit);
  return rows;
}
