import { and, asc, eq, inArray, max, notExists, sql } from "drizzle-orm";
import type { Curriculum } from "@tutorio/core";
import type { Db } from "../client";
import { classDrop, concept, conceptPrerequisite, course, curriculum, materialChunk, materialChunkConcept, materialUpload, misconceptionType, module, moduleEnrolment, user } from "../schema";
import { job } from "../schema/jobs";
import { conceptGenerationState, moduleConcept, moduleCourse, moduleCurriculum, type ConceptGenerationStatus, type ModuleBuiltFrom } from "../schema/modules-map";
import { createCurriculumIfAbsent } from "./curriculum";
import { newId } from "./ids";
import { lockModuleRowsTx, type ModuleRow } from "./modules";

export async function getModuleCurriculum(db: Db, moduleId: string): Promise<{ curriculumId: string; slug: string } | null> {
  const [row] = await db
    .select({ curriculumId: moduleCurriculum.curriculumId, slug: curriculum.slug })
    .from(moduleCurriculum)
    .innerJoin(curriculum, eq(curriculum.id, moduleCurriculum.curriculumId))
    .where(eq(moduleCurriculum.moduleId, moduleId));
  return row ?? null;
}

/** Enrolment grants only the status of a shared concept-preparation job for that module's current map. */
export async function getEnrolledConceptPreparationStatus(db: Db, userId: string, jobId: string, kind: string) {
  const [row] = await db.select({ status: job.status }).from(job)
    .innerJoin(moduleConcept, eq(moduleConcept.conceptId, job.dedupeKey))
    .innerJoin(moduleCurriculum, eq(moduleCurriculum.moduleId, moduleConcept.moduleId))
    .innerJoin(concept, and(eq(concept.id, moduleConcept.conceptId), eq(concept.curriculumId, moduleCurriculum.curriculumId)))
    .innerJoin(moduleEnrolment, and(eq(moduleEnrolment.moduleId, moduleConcept.moduleId), eq(moduleEnrolment.userId, userId)))
    .where(and(eq(job.id, jobId), eq(job.kind, kind), sql`${job.payload}->>'moduleId' = ${moduleConcept.moduleId}`, sql`${job.payload}->>'conceptId' = ${moduleConcept.conceptId}`));
  return row?.status ?? null;
}

export async function moduleOfCurriculum(db: Db, curriculumId: string): Promise<ModuleRow | null> {
  const [row] = await db
    .select({ module })
    .from(moduleCurriculum)
    .innerJoin(module, eq(module.id, moduleCurriculum.moduleId))
    .where(eq(moduleCurriculum.curriculumId, curriculumId));
  return row?.module ?? null;
}

/** The module a student's course belongs to; null for topic courses and for another student's course. */
export async function moduleOfCourse(db: Db, userId: string, courseId: string): Promise<ModuleRow | null> {
  const [row] = await db
    .select({ module })
    .from(moduleCourse)
    .innerJoin(module, eq(module.id, moduleCourse.moduleId))
    .where(and(eq(moduleCourse.courseId, courseId), eq(moduleCourse.userId, userId)));
  return row?.module ?? null;
}

/** Race-safe: the student's row in `user` is locked, so two requests end with one course. Returns the course id. */
export async function ensureModuleCourse(db: Db, userId: string, moduleId: string, curriculumId: string): Promise<string> {
  return db.transaction(async (tx) => {
    await tx.select({ id: user.id }).from(user).where(eq(user.id, userId)).for("update");
    const [existing] = await tx
      .select({ courseId: moduleCourse.courseId })
      .from(moduleCourse)
      .where(and(eq(moduleCourse.userId, userId), eq(moduleCourse.moduleId, moduleId)));
    if (existing !== undefined) return existing.courseId;
    const courseId = newId();
    await tx.insert(course).values({ id: courseId, userId, curriculumId, level: "intermediate" });
    await tx.insert(moduleCourse).values({ courseId, moduleId, userId });
    return courseId;
  });
}

export async function listModuleConcepts(
  db: Db,
  moduleId: string,
): Promise<{ conceptId: string; name:string; outlineTopic: number | null; generation: ConceptGenerationStatus }[]> {
  const rows = await db
    .select({ conceptId: moduleConcept.conceptId, name:concept.name, outlineTopic: moduleConcept.outlineTopic, generation: conceptGenerationState.status })
    .from(moduleConcept)
    .innerJoin(concept, eq(concept.id, moduleConcept.conceptId))
    .leftJoin(conceptGenerationState, eq(conceptGenerationState.conceptId, moduleConcept.conceptId))
    .where(eq(moduleConcept.moduleId, moduleId))
    .orderBy(asc(concept.position));
  return rows.map((r) => ({ conceptId: r.conceptId, name:r.name, outlineTopic: r.outlineTopic, generation: r.generation ?? "pending" }));
}

/**
 * Stores the module's map: the curriculum, its link to the module, a generation state per concept. False when another
 * request stored a map for the module first (nothing is written then).
 */
export async function storeModuleMap(
  db: Db,
  input: { moduleId: string; curriculum: Curriculum; builtBy: string; builtFrom: ModuleBuiltFrom; outlineTopics: ReadonlyMap<string, number | null>; ownerUserId?: string | null },
): Promise<boolean> {
  class AlreadyBuilt extends Error {}
  try {
    await db.transaction(async (tx) => {
      if (!(await createCurriculumIfAbsent(tx, input.curriculum, input.builtBy, input.ownerUserId ?? null))) throw new AlreadyBuilt();
      const linked = await tx
        .insert(moduleCurriculum)
        .values({ moduleId: input.moduleId, curriculumId: input.curriculum.id, builtBy: input.builtBy, builtFrom: input.builtFrom })
        .onConflictDoNothing()
        .returning({ moduleId: moduleCurriculum.moduleId });
      if (linked.length === 0) throw new AlreadyBuilt();
      await tx.insert(moduleConcept).values(input.curriculum.concepts.map((c) => ({ conceptId: c.id, moduleId: input.moduleId, outlineTopic: input.outlineTopics.get(c.id) ?? null })));
      await tx.insert(conceptGenerationState).values(input.curriculum.concepts.map((c) => ({ conceptId: c.id })));
    });
    return true;
  } catch (e) {
    if (e instanceof AlreadyBuilt) return false;
    throw e;
  }
}

export interface ConceptGenerationRow {
  status: ConceptGenerationStatus;
  attempts: number;
  lastAttemptAt: Date | null;
  readyAt: Date | null;
}

export async function getConceptGeneration(db: Db, conceptId: string): Promise<ConceptGenerationRow | null> {
  const [row] = await db.select().from(conceptGenerationState).where(eq(conceptGenerationState.conceptId, conceptId));
  return row === undefined ? null : { status: row.status, attempts: row.attempts, lastAttemptAt: row.lastAttemptAt, readyAt: row.readyAt };
}

/** Marks a concept as being written: counts the attempt. */
export async function beginConceptGeneration(db: Db, conceptId: string, now: Date): Promise<void> {
  await db
    .update(conceptGenerationState)
    .set({ status: "generating", attempts: sql`${conceptGenerationState.attempts} + 1`, lastAttemptAt: now })
    .where(eq(conceptGenerationState.conceptId, conceptId));
}

export async function finishConceptGeneration(db: Db, conceptId: string, status: "ready" | "failed" | "pending", now: Date): Promise<void> {
  await db
    .update(conceptGenerationState)
    .set({ status, ...(status === "ready" && { readyAt: now }) })
    .where(eq(conceptGenerationState.conceptId, conceptId));
}

/** The module concept ids of one module, with their names and descriptions, for mapping chunks. */
export async function listModuleConceptTexts(db: Db, moduleId: string): Promise<{ id: string; name: string; description: string }[]> {
  return db
    .select({ id: concept.id, name: concept.name, description: concept.description })
    .from(moduleConcept)
    .innerJoin(concept, eq(concept.id, moduleConcept.conceptId))
    .where(eq(moduleConcept.moduleId, moduleId))
    .orderBy(asc(concept.position));
}

/** Ready uploads of the given kinds that this student has in the module. */
export async function countReadyModuleUploads(db: Db, userId: string, moduleId: string, kinds: readonly MaterialKindName[]): Promise<number> {
  const [row] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(materialUpload)
    .where(and(eq(materialUpload.userId, userId), eq(materialUpload.moduleId, moduleId), eq(materialUpload.status, "ready"), inArray(materialUpload.kind, [...kinds])));
  return row?.n ?? 0;
}

type MaterialKindName = (typeof materialUpload.$inferSelect)["kind"];

/** The student's own passages from ready uploads of the given kinds, oldest file first, cut at `maxChars` in total. */
export async function listModuleUploadText(db: Db, userId: string, moduleId: string, kinds: readonly MaterialKindName[], maxChars: number): Promise<string> {
  const rows = await db
    .select({ text: materialChunk.text })
    .from(materialChunk)
    .innerJoin(materialUpload, eq(materialUpload.id, materialChunk.uploadId))
    .where(
      and(
        eq(materialChunk.userId, userId),
        eq(materialChunk.moduleId, moduleId),
        eq(materialUpload.status, "ready"),
        inArray(materialUpload.kind, [...kinds]),
      ),
    )
    .orderBy(asc(materialUpload.createdAt), asc(materialUpload.id), asc(materialChunk.position));
  let out = "";
  for (const r of rows) {
    if (out.length >= maxChars) break;
    out += (out === "" ? "" : "\n\n") + r.text;
  }
  return out.slice(0, maxChars);
}

/** The student's chunks in a module that are linked to no concept yet. */
export async function listUnmappedModuleChunks(db: Db, userId: string, moduleId: string, limit: number): Promise<{ id: string; text: string }[]> {
  return db
    .select({ id: materialChunk.id, text: materialChunk.text })
    .from(materialChunk)
    .innerJoin(materialUpload, eq(materialUpload.id, materialChunk.uploadId))
    .where(
      and(
        eq(materialChunk.userId, userId),
        eq(materialChunk.moduleId, moduleId),
        eq(materialUpload.status, "ready"),
        notExists(db.select({ one: sql`1` }).from(materialChunkConcept).where(eq(materialChunkConcept.chunkId, materialChunk.id))),
      ),
    )
    .orderBy(asc(materialUpload.createdAt), asc(materialUpload.id), asc(materialChunk.position))
    .limit(limit);
}

/** Recomputes `mapped_chunk_count` for the student's uploads in a module from the links that exist. */
export async function refreshMappedChunkCounts(db: Db, userId: string, moduleId: string): Promise<void> {
  await db.execute(sql`
    update material_upload u set mapped_chunk_count = (
      select count(*)::int from material_chunk c
      where c.upload_id = u.id and exists (select 1 from material_chunk_concept l where l.chunk_id = c.id)
    )
    where u.user_id = ${userId} and u.module_id = ${moduleId}`);
}

/** Students enrolled in the module who have ready files in it. */
export async function listEnrolledUploaders(db: Db, moduleId: string): Promise<string[]> {
  const rows = await db
    .selectDistinct({ userId: moduleEnrolment.userId })
    .from(moduleEnrolment)
    .innerJoin(materialUpload, and(eq(materialUpload.userId, moduleEnrolment.userId), eq(materialUpload.moduleId, moduleEnrolment.moduleId)))
    .where(and(eq(moduleEnrolment.moduleId, moduleId), eq(materialUpload.status, "ready")));
  return rows.map((r) => r.userId);
}

/** The student's uploads (all, or one course's or module's) as bare references, for handlers that must run before deletion. */
export async function listUploadRefs(
  db: Db,
  userId: string,
  owner?: { courseId: string } | { moduleId: string },
): Promise<{ id: string; kind: MaterialKindName; courseId: string | null; moduleId: string | null }[]> {
  const ownerFilter =
    owner === undefined ? undefined : "courseId" in owner ? eq(materialUpload.courseId, owner.courseId) : eq(materialUpload.moduleId, owner.moduleId);
  return db
    .select({ id: materialUpload.id, kind: materialUpload.kind, courseId: materialUpload.courseId, moduleId: materialUpload.moduleId })
    .from(materialUpload)
    .where(and(eq(materialUpload.userId, userId), ownerFilter));
}

/** The student's course for a module, if they have one. */
export async function getModuleCourseId(db: Db, userId: string, moduleId: string): Promise<string | null> {
  const [row] = await db
    .select({ courseId: moduleCourse.courseId })
    .from(moduleCourse)
    .where(and(eq(moduleCourse.userId, userId), eq(moduleCourse.moduleId, moduleId)));
  return row?.courseId ?? null;
}

/**
 * Grows a custom module's map (CD-008). `curriculum` is the whole assembled map (existing plus new concepts) and
 * `newConceptIds` names the ones to add; nothing else in it is written. The module row is locked, so two growths cannot
 * interleave. With no map yet, the whole curriculum is stored as a private map of `ownerUserId`. Returns the concepts added.
 */
export async function appendModuleConcepts(
  db: Db,
  input: { moduleId: string; ownerUserId: string; curriculum: Curriculum; newConceptIds: ReadonlySet<string>; builtFrom: ModuleBuiltFrom; outlineTopics?: ReadonlyMap<string, number | null> },
): Promise<string[]> {
  return db.transaction(async (tx) => {
    await lockModuleRowsTx(tx, [input.moduleId]);
    const link = await getModuleCurriculum(tx, input.moduleId);
    const fresh = input.curriculum.concepts.filter((c) => input.newConceptIds.has(c.id));
    if (link === null) {
      const stored = await storeModuleMap(tx, { moduleId: input.moduleId, curriculum: input.curriculum, builtBy: input.ownerUserId, builtFrom: input.builtFrom, outlineTopics: input.outlineTopics ?? new Map(), ownerUserId: input.ownerUserId });
      return stored ? input.curriculum.concepts.map((c) => c.id) : [];
    }
    if (link.curriculumId !== input.curriculum.id || fresh.length === 0) return [];
    const [last] = await tx.select({ at: max(concept.position) }).from(concept).where(eq(concept.curriculumId, link.curriculumId));
    let position = (last?.at ?? -1) + 1;
    for (const c of fresh) {
      await tx.insert(concept).values({ id: c.id, curriculumId: link.curriculumId, name: c.name, description: c.description, difficulty: c.difficulty, position });
      position += 1;
    }
    for (const c of fresh) {
      if (c.prerequisite_concept_ids.length === 0) continue;
      await tx.insert(conceptPrerequisite).values(c.prerequisite_concept_ids.map((prerequisiteId, at) => ({ conceptId: c.id, prerequisiteId, position: at })));
    }
    const mine = input.curriculum.misconceptions.filter((m) => input.newConceptIds.has(m.concept_id));
    if (mine.length > 0) {
      await tx.insert(misconceptionType).values(mine.map((m, at) => ({ id: m.id, conceptId: m.concept_id, description: m.description, indicators: m.indicators, position: at })));
    }
    await tx.insert(moduleConcept).values(fresh.map((c) => ({ conceptId: c.id, moduleId: input.moduleId, outlineTopic: input.outlineTopics?.get(c.id) ?? null })));
    await tx.insert(conceptGenerationState).values(fresh.map((c) => ({ conceptId: c.id })));
    return fresh.map((c) => c.id);
  });
}

/** Marks the drop as having had its one map-growth attempt, so a retry or a re-analysis cannot spend another planner call. */
export async function setDropMapExtended(db: Db, userId: string, dropId: string, now: Date): Promise<boolean> {
  const rows = await db
    .update(classDrop)
    .set({ mapExtendedAt: now })
    .where(and(eq(classDrop.id, dropId), eq(classDrop.userId, userId), sql`${classDrop.mapExtendedAt} is null`))
    .returning({ id: classDrop.id });
  return rows.length > 0;
}
