import { and, asc, desc, eq, inArray, sql } from "drizzle-orm";
import type { Db } from "../client";
import { classDrop, materialUpload } from "../schema";
import { deleteUploadsWhere, isEnrolledInModule, type MaterialUploadRow } from "./materials";

export type ClassDropRow = typeof classDrop.$inferSelect;
export type ClassDropStatus = ClassDropRow["status"];

/** Every query takes `userId` and filters on it: a drop of another student is never returned, changed or deleted. */

export interface NewClassDrop {
  id: string;
  moduleId: string;
  title: string;
  /** `YYYY-MM-DD`. */
  takenOn: string;
}

/** Adding a class needs enrolment, like adding a file to the module. Null when the student is not enrolled. */
export async function createClassDrop(db: Db, userId: string, input: NewClassDrop, now: Date): Promise<ClassDropRow | null> {
  if (!(await isEnrolledInModule(db, userId, input.moduleId))) return null;
  const [row] = await db
    .insert(classDrop)
    .values({ id: input.id, userId, moduleId: input.moduleId, title: input.title, takenOn: input.takenOn, status: "processing", createdAt: now, updatedAt: now })
    .returning();
  if (row === undefined) throw new Error("class drop insert returned no row");
  return row;
}

export async function getClassDrop(db: Db, userId: string, dropId: string): Promise<ClassDropRow | null> {
  const [row] = await db.select().from(classDrop).where(and(eq(classDrop.id, dropId), eq(classDrop.userId, userId)));
  return row ?? null;
}

/** Newest class first. Listing needs ownership, not enrolment, so a student who left a module still sees their drops. */
export async function listClassDrops(db: Db, userId: string, moduleId: string): Promise<ClassDropRow[]> {
  return db
    .select()
    .from(classDrop)
    .where(and(eq(classDrop.userId, userId), eq(classDrop.moduleId, moduleId)))
    .orderBy(desc(classDrop.takenOn), desc(classDrop.createdAt), desc(classDrop.id));
}

/** The files of the given drops, in drop order. Only the student's own rows. */
export async function listDropUploads(db: Db, userId: string, dropIds: readonly string[]): Promise<MaterialUploadRow[]> {
  if (dropIds.length === 0) return [];
  return db
    .select()
    .from(materialUpload)
    .where(and(eq(materialUpload.userId, userId), inArray(materialUpload.dropId, [...dropIds])))
    .orderBy(asc(materialUpload.dropId), asc(materialUpload.dropPosition), asc(materialUpload.id));
}

/** The place the next file takes in a drop (0 for an empty one). */
export async function nextDropPosition(db: Db, userId: string, dropId: string): Promise<number> {
  const [row] = await db
    .select({ next: sql<number>`coalesce(max(${materialUpload.dropPosition}) + 1, 0)::int` })
    .from(materialUpload)
    .where(and(eq(materialUpload.userId, userId), eq(materialUpload.dropId, dropId)));
  return row?.next ?? 0;
}

/** An earlier picture with the same content in this student's module (in a drop or not), so a repeat costs nothing. */
export async function findUploadByContentHash(db: Db, userId: string, moduleId: string, contentHash: string): Promise<MaterialUploadRow | null> {
  const [row] = await db
    .select()
    .from(materialUpload)
    .where(and(eq(materialUpload.userId, userId), eq(materialUpload.moduleId, moduleId), eq(materialUpload.contentHash, contentHash)))
    .orderBy(asc(materialUpload.createdAt), asc(materialUpload.id))
    .limit(1);
  return row ?? null;
}

export async function setClassDropStatus(db: Db, userId: string, dropId: string, status: ClassDropStatus, now: Date): Promise<boolean> {
  const rows = await db
    .update(classDrop)
    .set({ status, updatedAt: now })
    .where(and(eq(classDrop.id, dropId), eq(classDrop.userId, userId)))
    .returning({ id: classDrop.id });
  return rows.length > 0;
}

/**
 * `ready` once the drop has at least one file and none is still processing; a file stuck in `processing` since before
 * `staleBefore` no longer counts (the file list shows it as timed out). Returns the status and whether it changed, so
 * the caller can fire the "drop is ready" hook exactly once per transition.
 */
export async function refreshClassDropStatus(db: Db, userId: string, dropId: string, staleBefore: Date, now: Date): Promise<{ status: ClassDropStatus; changed: boolean }> {
  const drop = await getClassDrop(db, userId, dropId);
  if (drop === null) return { status: "processing", changed: false };
  const [counts] = await db
    .select({
      files: sql<number>`count(*)::int`,
      busy: sql<number>`count(*) filter (where ${materialUpload.status} = 'processing' and ${materialUpload.createdAt} > ${staleBefore})::int`,
    })
    .from(materialUpload)
    .where(and(eq(materialUpload.userId, userId), eq(materialUpload.dropId, dropId)));
  const status: ClassDropStatus = (counts?.files ?? 0) > 0 && (counts?.busy ?? 0) === 0 ? "ready" : "processing";
  if (status === drop.status) return { status, changed: false };
  await setClassDropStatus(db, userId, dropId, status, now);
  return { status, changed: true };
}

/**
 * Deletes the drop and its files' rows (chunks and concept links go with them). Returns the storage keys of the files,
 * or null if the drop is not the student's. The caller deletes the stored files first: a foreign key cannot reach them.
 */
export async function deleteClassDrop(db: Db, userId: string, dropId: string, now = new Date()): Promise<string[] | null> {
  return db.transaction(async (tx) => {
    if ((await getClassDrop(tx, userId, dropId)) === null) return null;
    const keys = await deleteUploadsWhere(tx, userId, eq(materialUpload.dropId, dropId), now);
    await tx.delete(classDrop).where(and(eq(classDrop.id, dropId), eq(classDrop.userId, userId)));
    return keys;
  });
}
