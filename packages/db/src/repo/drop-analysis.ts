import { and, asc, eq, inArray, isNotNull, isNull, sql } from "drizzle-orm";
import type { Db } from "../client";
import {
  classDrop,
  classDropConcept,
  classDropTopic,
  classDropTopicChunk,
  concept,
  conceptPrerequisite,
  masteryRecord,
  materialChunk,
  materialChunkConcept,
  materialUpload,
} from "../schema";
import { newId } from "./ids";

/** Every function takes `userId` and filters on it: another student's drop, passages and topics are never read or changed. */

export type DropTopicStatus = (typeof classDropTopic.$inferSelect)["status"];
export type DropConceptRole = (typeof classDropConcept.$inferSelect)["role"];

export interface DropPassage {
  id: string;
  text: string;
  origin: (typeof materialChunk.$inferSelect)["origin"];
}

/** The passages of a drop (files in drop order, passages in reading order) and which concepts each is linked to. */
export async function listDropPassages(db: Db, userId: string, dropId: string): Promise<{ passages: DropPassage[]; links: { chunkId: string; conceptId: string }[] }> {
  const passages = await db
    .select({ id: materialChunk.id, text: materialChunk.text, origin: materialChunk.origin })
    .from(materialChunk)
    .innerJoin(materialUpload, eq(materialUpload.id, materialChunk.uploadId))
    .where(and(eq(materialUpload.userId, userId), eq(materialUpload.dropId, dropId), eq(materialChunk.userId, userId)))
    .orderBy(asc(materialUpload.dropPosition), asc(materialUpload.id), asc(materialChunk.position));
  if (passages.length === 0) return { passages, links: [] };
  const links = await db
    .select({ chunkId: materialChunkConcept.chunkId, conceptId: materialChunkConcept.conceptId })
    .from(materialChunkConcept)
    .where(and(eq(materialChunkConcept.userId, userId), inArray(materialChunkConcept.chunkId, passages.map((p) => p.id))));
  return { passages, links };
}

/** Prerequisite pairs of the given concepts. The concept map is shared, so this takes no owner. */
export async function listPrerequisitesOf(db: Db, conceptIds: readonly string[]): Promise<{ conceptId: string; prerequisiteId: string }[]> {
  if (conceptIds.length === 0) return [];
  return db
    .select({ conceptId: conceptPrerequisite.conceptId, prerequisiteId: conceptPrerequisite.prerequisiteId })
    .from(conceptPrerequisite)
    .where(inArray(conceptPrerequisite.conceptId, [...conceptIds]));
}

/** The student's mastery state per concept; a concept with no record is not in the result (it is UNKNOWN). */
export async function listMasteryStates(db: Db, userId: string, conceptIds: readonly string[]): Promise<Map<string, (typeof masteryRecord.$inferSelect)["state"]>> {
  if (conceptIds.length === 0) return new Map();
  const rows = await db
    .select({ conceptId: masteryRecord.conceptId, state: masteryRecord.state })
    .from(masteryRecord)
    .where(and(eq(masteryRecord.userId, userId), inArray(masteryRecord.conceptId, [...conceptIds])));
  return new Map(rows.map((r) => [r.conceptId, r.state] as const));
}

export interface NewDropTopic {
  name: string;
  description: string;
  chunkIds: readonly string[];
}

export interface DropAnalysisInput {
  concepts: readonly { conceptId: string; role: DropConceptRole; chunkCount: number }[];
  topics: readonly NewDropTopic[];
}

/**
 * Stores a fresh analysis. Covered and assumed rows and still-proposed topics are replaced; topics the student already
 * accepted or dismissed stay, and a new proposal with the same name as one of them is not added again. Passage ids that
 * are not the drop's own are dropped. False when the drop is not the student's.
 */
export async function replaceDropAnalysis(db: Db, userId: string, dropId: string, input: DropAnalysisInput, now: Date): Promise<boolean> {
  return db.transaction(async (tx) => {
    const locked = await tx
      .select({ id: classDrop.id })
      .from(classDrop)
      .where(and(eq(classDrop.id, dropId), eq(classDrop.userId, userId)))
      .for("update");
    if (locked.length === 0) return false;
    await tx.delete(classDropConcept).where(eq(classDropConcept.dropId, dropId));
    await tx.delete(classDropTopic).where(and(eq(classDropTopic.dropId, dropId), eq(classDropTopic.userId, userId), eq(classDropTopic.status, "proposed")));
    if (input.concepts.length > 0) {
      await tx.insert(classDropConcept).values(input.concepts.map((c) => ({ dropId, conceptId: c.conceptId, role: c.role, chunkCount: c.chunkCount })));
    }
    const kept = await tx.select({ name: classDropTopic.name }).from(classDropTopic).where(and(eq(classDropTopic.dropId, dropId), eq(classDropTopic.userId, userId)));
    const seen = new Set(kept.map((t) => t.name.toLowerCase()));
    const own = new Set(
      (
        await tx
          .select({ id: materialChunk.id })
          .from(materialChunk)
          .innerJoin(materialUpload, eq(materialUpload.id, materialChunk.uploadId))
          .where(and(eq(materialUpload.userId, userId), eq(materialUpload.dropId, dropId)))
      ).map((r) => r.id),
    );
    for (const topic of input.topics) {
      const key = topic.name.toLowerCase();
      const chunkIds = [...new Set(topic.chunkIds.filter((id) => own.has(id)))];
      if (seen.has(key) || chunkIds.length === 0) continue;
      seen.add(key);
      const id = newId();
      await tx.insert(classDropTopic).values({ id, dropId, userId, name: topic.name, description: topic.description, status: "proposed", createdAt: now });
      await tx.insert(classDropTopicChunk).values(chunkIds.map((chunkId) => ({ topicId: id, chunkId })));
    }
    await tx.update(classDrop).set({ analysedAt: now }).where(eq(classDrop.id, dropId));
    return true;
  });
}

export interface DropAnalysisRow {
  /** Null until the first analysis finishes. */
  analysedAt: Date | null;
  concepts: { conceptId: string; name: string; description: string; role: DropConceptRole; chunkCount: number }[];
  topics: { id: string; name: string; description: string; status: DropTopicStatus; conceptId: string | null; chunkCount: number }[];
}

/** The stored analysis of one of the student's drops, or null when the drop is not theirs. */
export async function getDropAnalysis(db: Db, userId: string, dropId: string): Promise<DropAnalysisRow | null> {
  const [drop] = await db.select({ analysedAt: classDrop.analysedAt }).from(classDrop).where(and(eq(classDrop.id, dropId), eq(classDrop.userId, userId)));
  if (drop === undefined) return null;
  const concepts = await db
    .select({ conceptId: classDropConcept.conceptId, name: concept.name, description: concept.description, role: classDropConcept.role, chunkCount: classDropConcept.chunkCount })
    .from(classDropConcept)
    .innerJoin(concept, eq(concept.id, classDropConcept.conceptId))
    .where(eq(classDropConcept.dropId, dropId))
    .orderBy(asc(concept.position), asc(concept.id));
  const topics = await db
    .select({
      id: classDropTopic.id,
      name: classDropTopic.name,
      description: classDropTopic.description,
      status: classDropTopic.status,
      conceptId: classDropTopic.conceptId,
      chunkCount: sql<number>`(select count(*)::int from ${classDropTopicChunk} where ${classDropTopicChunk.topicId} = ${classDropTopic.id})`,
    })
    .from(classDropTopic)
    .where(and(eq(classDropTopic.dropId, dropId), eq(classDropTopic.userId, userId)))
    .orderBy(asc(classDropTopic.createdAt), asc(classDropTopic.id));
  return { analysedAt: drop.analysedAt, concepts, topics };
}

/** A drop's accepted extra topics that became private concepts, in the order the student accepted them. */
export async function listAcceptedDropTopics(db: Db, userId: string, dropId: string): Promise<Array<{ conceptId: string; name: string }>> {
  const rows = await db
    .select({ conceptId: classDropTopic.conceptId, name: classDropTopic.name })
    .from(classDropTopic)
    .where(and(eq(classDropTopic.dropId, dropId), eq(classDropTopic.userId, userId), eq(classDropTopic.status, "accepted"), isNotNull(classDropTopic.conceptId)))
    .orderBy(asc(classDropTopic.acceptedAt), asc(classDropTopic.id));
  // The query already drops null concepts; this narrows the type without a cast.
  return rows.flatMap((r) => (r.conceptId === null ? [] : [{ conceptId: r.conceptId, name: r.name }]));
}

/** Accepts or dismisses a proposed topic. False when it is not the student's or has already been decided. */
export async function setDropTopicStatus(db: Db, userId: string, topicId: string, status: Exclude<DropTopicStatus, "proposed">): Promise<boolean> {
  const rows = await db
    .update(classDropTopic)
    .set({ status })
    .where(and(eq(classDropTopic.id, topicId), eq(classDropTopic.userId, userId), eq(classDropTopic.status, "proposed")))
    .returning({ id: classDropTopic.id });
  return rows.length > 0;
}

/** The drop a topic belongs to, so an action can revalidate its page. Null when the topic is not the student's. */
export async function getDropTopicOwnerDrop(db: Db, userId: string, topicId: string): Promise<{ dropId: string } | null> {
  const [row] = await db.select({ dropId: classDropTopic.dropId }).from(classDropTopic).where(and(eq(classDropTopic.id, topicId), eq(classDropTopic.userId, userId)));
  return row ?? null;
}

/** Ids of the student's ready drops in a module that have never been analysed (for example, the map did not exist yet). */
export async function listUnanalysedReadyDrops(db: Db, userId: string, moduleId: string): Promise<string[]> {
  const rows = await db
    .select({ id: classDrop.id })
    .from(classDrop)
    .where(and(eq(classDrop.userId, userId), eq(classDrop.moduleId, moduleId), eq(classDrop.status, "ready"), isNull(classDrop.analysedAt)))
    .orderBy(asc(classDrop.id));
  return rows.map((r) => r.id);
}

export interface DropGroundingChunk {
  chunkId: string;
  uploadId: string;
  fileName: string;
  mimeType: string;
  /** 0-based order of the file within the drop. */
  dropPosition: number;
  position: number;
  text: string;
  origin: (typeof materialChunk.$inferSelect)["origin"];
}

/** Every passage of the drop's ready files, in drop order then reading order. Only this drop's own files are read. */
export async function listDropGroundingChunks(db: Db, userId: string, dropId: string): Promise<DropGroundingChunk[]> {
  const rows = await db
    .select({
      chunkId: materialChunk.id,
      uploadId: materialUpload.id,
      fileName: materialUpload.fileName,
      mimeType: materialUpload.mimeType,
      dropPosition: materialUpload.dropPosition,
      position: materialChunk.position,
      text: materialChunk.text,
      origin: materialChunk.origin,
    })
    .from(materialChunk)
    .innerJoin(materialUpload, eq(materialUpload.id, materialChunk.uploadId))
    .where(and(
      eq(materialUpload.userId, userId),
      eq(materialUpload.dropId, dropId),
      eq(materialUpload.status, "ready"),
      eq(materialChunk.userId, userId),
      isNotNull(materialUpload.dropPosition),
    ))
    .orderBy(asc(materialUpload.dropPosition), asc(materialUpload.id), asc(materialChunk.position));
  return rows.flatMap((r) => (r.dropPosition === null ? [] : [{ ...r, dropPosition: r.dropPosition }]));
}
