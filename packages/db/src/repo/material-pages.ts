import { and, asc, desc, eq, inArray, or, sql } from "drizzle-orm";
import type { Db } from "../client";
import { materialChunk, materialChunkConcept, materialUpload, type MaterialChunkOrigin } from "../schema";
import { materialChunkPage } from "../schema/material-pages";

export async function insertMaterialChunkPages(
  db: Db,
  pages: readonly { chunkId: string; pageFrom: number; pageTo: number }[],
): Promise<void> {
  if (pages.length > 0) await db.insert(materialChunkPage).values([...pages]);
}

export type GroundingOwner = { courseId: string; moduleId?: string } | { moduleId: string };

export interface GroundingChunk {
  chunkId: string;
  uploadId: string;
  fileName: string;
  position: number;
  text: string;
  origin: MaterialChunkOrigin;
  pageFrom: number | null;
  pageTo: number | null;
}

/** Mapped passages come first. Lexical matches fill the remaining slots, inside the same user and course/module scope. */
export async function listGroundingChunks(
  db: Db,
  input: {
    userId: string;
    owner: GroundingOwner;
    conceptIds: readonly string[];
    terms: readonly string[];
    limit: number;
    wholeModule?: boolean;
  },
): Promise<GroundingChunk[]> {
  const { userId, owner, conceptIds, terms, limit, wholeModule } = input;
  const courseId = "courseId" in owner ? owner.courseId : undefined;
  const moduleId = owner.moduleId;
  const termQueries = terms.map((term) => sql`plainto_tsquery('english', ${term})`);
  const tsQuery = termQueries.length === 0 ? sql`''::tsquery` : sql.join(termQueries, sql` || `);
  const mapped = conceptIds.length === 0 ? undefined : sql`exists (
    select 1 from ${materialChunkConcept}
    where ${materialChunkConcept.chunkId} = ${materialChunk.id}
      and ${materialChunkConcept.userId} = ${userId}
      and ${inArray(materialChunkConcept.conceptId, [...conceptIds])}
  )`;
  const rank = sql`ts_rank_cd(${materialChunk.search}, ${tsQuery})`;
  return db
    .select({
      chunkId: materialChunk.id,
      uploadId: materialUpload.id,
      fileName: materialUpload.fileName,
      position: materialChunk.position,
      text: materialChunk.text,
      origin: materialChunk.origin,
      pageFrom: materialChunkPage.pageFrom,
      pageTo: materialChunkPage.pageTo,
    })
    .from(materialChunk)
    .innerJoin(materialUpload, eq(materialUpload.id, materialChunk.uploadId))
    .leftJoin(materialChunkPage, eq(materialChunkPage.chunkId, materialChunk.id))
    .where(and(
      eq(materialChunk.userId, userId),
      eq(materialUpload.userId, userId),
      eq(materialUpload.status, "ready"),
      or(
        courseId === undefined ? undefined : and(eq(materialUpload.courseId, courseId), eq(materialChunk.courseId, courseId)),
        moduleId === undefined ? undefined : and(eq(materialUpload.moduleId, moduleId), eq(materialChunk.moduleId, moduleId)),
      ),
      wholeModule === true ? undefined : or(mapped, sql`${materialChunk.search} @@ (${tsQuery})`),
    ))
    .orderBy(...(mapped === undefined ? [] : [desc(mapped)]), desc(rank), asc(materialUpload.id), asc(materialChunk.position))
    .limit(limit);
}

/** Every citation must still belong to a ready upload owned by the student reading the note. */
export async function listReadyCitationUploadIds(db: Db, userId: string, uploadIds: readonly string[]): Promise<Set<string>> {
  if (uploadIds.length === 0) return new Set();
  const rows = await db.select({ id: materialUpload.id }).from(materialUpload).where(and(
    eq(materialUpload.userId, userId),
    eq(materialUpload.status, "ready"),
    inArray(materialUpload.id, [...new Set(uploadIds)]),
  ));
  return new Set(rows.map((row) => row.id));
}
