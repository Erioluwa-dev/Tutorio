import { and, eq, gt, ne, sql } from "drizzle-orm";
import type { Db } from "../client";
import {
  classDrop,
  classDropConcept,
  classDropTopic,
  classDropTopicChunk,
  concept,
  course,
  curriculum,
  materialChunkConcept,
} from "../schema";
import { conceptGenerationState, moduleCurriculum, moduleOverlay, overlayConceptPrerequisite } from "../schema/modules-map";

/** How many extra topics one student may accept in a rolling day. Each one costs question-writing calls later (D-42). */
export const MAX_ACCEPTED_TOPICS_PER_DAY = 5;
const DAY_MS = 24 * 60 * 60 * 1000;

/** An overlay concept sits mid-scale until it has evidence; the shared map's planner sets real difficulty for shared concepts only. */
const OVERLAY_DIFFICULTY = 3;

/** The one overlay curriculum and course of a student for a module. Deterministic ids make concurrent first accepts converge on one row. */
const overlayCurriculumId = (userId: string, moduleId: string): string => `ovl-${userId}-${moduleId}`;
const overlayCourseId = (userId: string, moduleId: string): string => `ovlc-${userId}-${moduleId}`;

export type AcceptTopicResult =
  | { ok: true; dropId: string; conceptId: string; created: boolean }
  | { ok: false; code: "not_found" | "daily_cap" };

/**
 * Accepts a proposed topic and turns it into a concept in the student's private overlay (D-42): the concept, its link
 * to the topic, prerequisites on the covered concepts of the drop, and the topic's passages as grounding. Accepting
 * a topic that is already accepted returns the same concept. The shared module map and curriculum are never written.
 */
export async function acceptDropTopic(db: Db, userId: string, topicId: string, now: Date): Promise<AcceptTopicResult> {
  return db.transaction(async (tx) => {
    const [topic] = await tx
      .select({ id: classDropTopic.id, dropId: classDropTopic.dropId, name: classDropTopic.name, description: classDropTopic.description, status: classDropTopic.status, conceptId: classDropTopic.conceptId })
      .from(classDropTopic)
      .where(and(eq(classDropTopic.id, topicId), eq(classDropTopic.userId, userId)))
      .for("update");
    if (topic === undefined || topic.status === "dismissed") return { ok: false, code: "not_found" } as const;
    if (topic.conceptId !== null) return { ok: true, dropId: topic.dropId, conceptId: topic.conceptId, created: false } as const;

    const [{ n } = { n: 0 }] = await tx
      .select({ n: sql<number>`count(*)::int` })
      .from(classDropTopic)
      .where(and(eq(classDropTopic.userId, userId), ne(classDropTopic.id, topicId), gt(classDropTopic.acceptedAt, new Date(now.getTime() - DAY_MS))));
    if (n >= MAX_ACCEPTED_TOPICS_PER_DAY) return { ok: false, code: "daily_cap" } as const;

    const [drop] = await tx.select({ moduleId: classDrop.moduleId }).from(classDrop).where(and(eq(classDrop.id, topic.dropId), eq(classDrop.userId, userId)));
    const [shared] = drop === undefined
      ? []
      : await tx
          .select({ generation: curriculum.generation })
          .from(moduleCurriculum)
          .innerJoin(curriculum, eq(curriculum.id, moduleCurriculum.curriculumId))
          .where(eq(moduleCurriculum.moduleId, drop.moduleId));
    if (drop === undefined || shared === undefined) return { ok: false, code: "not_found" } as const;

    const curriculumId = overlayCurriculumId(userId, drop.moduleId);
    const courseId = overlayCourseId(userId, drop.moduleId);
    // The question writer needs the module's generation context (domain, level); the overlay copies it and never edits the shared row.
    await tx
      .insert(curriculum)
      .values({ id: curriculumId, slug: curriculumId, title: "Your extra topics", version: "1", status: "generated", generation: shared.generation, ownerUserId: userId })
      .onConflictDoNothing();
    await tx.insert(course).values({ id: courseId, userId, curriculumId, level: "intermediate" }).onConflictDoNothing();
    await tx.insert(moduleOverlay).values({ userId, moduleId: drop.moduleId, curriculumId, courseId }).onConflictDoNothing();

    // The id carries the curriculum slug as the planner expects, and the topic id keeps it from colliding with any shared key.
    const conceptId = `${curriculumId}--topic-${topicId}`;
    const [{ count } = { count: 0 }] = await tx.select({ count: sql<number>`count(*)::int` }).from(concept).where(eq(concept.curriculumId, curriculumId));
    await tx
      .insert(concept)
      .values({ id: conceptId, curriculumId, name: topic.name, description: topic.description, difficulty: OVERLAY_DIFFICULTY, position: count })
      .onConflictDoNothing();
    await tx.insert(conceptGenerationState).values({ conceptId }).onConflictDoNothing();

    const covered = await tx
      .select({ conceptId: classDropConcept.conceptId })
      .from(classDropConcept)
      .where(and(eq(classDropConcept.dropId, topic.dropId), eq(classDropConcept.role, "covered")));
    if (covered.length > 0) {
      await tx.insert(overlayConceptPrerequisite).values(covered.map((c) => ({ conceptId, prerequisiteConceptId: c.conceptId }))).onConflictDoNothing();
    }
    const chunks = await tx.select({ chunkId: classDropTopicChunk.chunkId }).from(classDropTopicChunk).where(eq(classDropTopicChunk.topicId, topicId));
    if (chunks.length > 0) {
      await tx.insert(materialChunkConcept).values(chunks.map((c) => ({ chunkId: c.chunkId, conceptId, userId }))).onConflictDoNothing();
    }
    await tx.update(classDropTopic).set({ status: "accepted", conceptId, acceptedAt: now }).where(eq(classDropTopic.id, topicId));
    return { ok: true, dropId: topic.dropId, conceptId, created: true } as const;
  });
}

export interface OverlayConcept {
  conceptId: string;
  name: string;
  moduleId: string;
  curriculumId: string;
  curriculumSlug: string;
  courseId: string;
}

/** An overlay concept, only for the student who owns it. Anyone else gets null, as for a concept that does not exist. */
export async function getOverlayConcept(db: Db, userId: string, conceptId: string): Promise<OverlayConcept | null> {
  const [row] = await db
    .select({ conceptId: concept.id, name: concept.name, moduleId: moduleOverlay.moduleId, curriculumId: curriculum.id, curriculumSlug: curriculum.slug, courseId: moduleOverlay.courseId })
    .from(concept)
    .innerJoin(curriculum, eq(curriculum.id, concept.curriculumId))
    .innerJoin(moduleOverlay, eq(moduleOverlay.curriculumId, curriculum.id))
    .where(and(eq(concept.id, conceptId), eq(curriculum.ownerUserId, userId), eq(moduleOverlay.userId, userId)));
  return row ?? null;
}

/** A student's own extra topics for one module, in the order they were accepted. Scoped by owner in the query, so nobody else's appear. */
export async function listOverlayConcepts(db: Db, userId: string, moduleId: string): Promise<Array<{ conceptId: string; name: string }>> {
  return db
    .select({ conceptId: concept.id, name: concept.name })
    .from(concept)
    .innerJoin(curriculum, eq(curriculum.id, concept.curriculumId))
    .innerJoin(moduleOverlay, eq(moduleOverlay.curriculumId, curriculum.id))
    .where(and(eq(moduleOverlay.userId, userId), eq(moduleOverlay.moduleId, moduleId), eq(curriculum.ownerUserId, userId)))
    .orderBy(concept.position);
}

/** The shared concepts an overlay concept builds on. */
export async function listOverlayPrerequisites(db: Db, userId: string, conceptId: string): Promise<string[]> {
  if ((await getOverlayConcept(db, userId, conceptId)) === null) return [];
  const rows = await db.select({ id: overlayConceptPrerequisite.prerequisiteConceptId }).from(overlayConceptPrerequisite).where(eq(overlayConceptPrerequisite.conceptId, conceptId));
  return rows.map((r) => r.id);
}
