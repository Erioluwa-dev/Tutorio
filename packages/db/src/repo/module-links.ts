import { and, asc, eq, inArray, isNull, or, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import type { Db } from "../client";
import { concept, conceptPrerequisite, module, moduleEnrolment } from "../schema";
import { crossConceptPrerequisite, modulePrerequisite } from "../schema/module-links";
import { moduleConcept, moduleCourse, moduleCurriculum } from "../schema/modules-map";
import { lockJobAttempt, type JobRow } from "./jobs";

interface ModulePrerequisiteSeed {
  institution: string;
  code: string;
  prerequisiteCode: string;
}

export async function seedModulePrerequisites(db: Db, seeds: readonly ModulePrerequisiteSeed[]): Promise<void> {
  if (seeds.length === 0) return;
  const institutions = [...new Set(seeds.map((seed) => seed.institution))];
  const modules = await db.select().from(module).where(and(isNull(module.ownerUserId), inArray(module.institution, institutions)));
  const ids = new Map(modules.map((mod) => [JSON.stringify([mod.institution, mod.code]), mod.id]));
  const pairs = seeds.flatMap(({ institution, code, prerequisiteCode }) => {
    const moduleId = ids.get(JSON.stringify([institution, code]));
    const prerequisiteModuleId = ids.get(JSON.stringify([institution, prerequisiteCode]));
    return moduleId === undefined || prerequisiteModuleId === undefined || moduleId === prerequisiteModuleId
      ? []
      : [{ moduleId, prerequisiteModuleId }];
  });
  if (pairs.length > 0) await db.insert(modulePrerequisite).values(pairs).onConflictDoNothing();
}

interface LinkMap {
  moduleId: string;
  code: string;
  title: string;
  curriculumId: string;
  createdAt: Date;
}

export interface ModuleLinkPair {
  target: LinkMap;
  prerequisite: LinkMap;
}

const prerequisiteMap = alias(moduleCurriculum, "prerequisite_map");
const prerequisiteModule = alias(module, "prerequisite_module");

export async function listReadyModuleLinkPairs(db: Db, options: { moduleId?: string; lockPairs?: boolean } = {}): Promise<ModuleLinkPair[]> {
  const { moduleId, lockPairs } = options;
  const query = db.select({
    target: { moduleId: module.id, code: module.code, title: module.title, curriculumId: moduleCurriculum.curriculumId, createdAt: moduleCurriculum.createdAt },
    prerequisite: { moduleId: prerequisiteModule.id, code: prerequisiteModule.code, title: prerequisiteModule.title, curriculumId: prerequisiteMap.curriculumId, createdAt: prerequisiteMap.createdAt },
  }).from(modulePrerequisite)
    .innerJoin(moduleCurriculum, eq(moduleCurriculum.moduleId, modulePrerequisite.moduleId))
    .innerJoin(prerequisiteMap, eq(prerequisiteMap.moduleId, modulePrerequisite.prerequisiteModuleId))
    .innerJoin(module, eq(module.id, modulePrerequisite.moduleId))
    .innerJoin(prerequisiteModule, eq(prerequisiteModule.id, modulePrerequisite.prerequisiteModuleId))
    .where(moduleId === undefined ? undefined : or(eq(modulePrerequisite.moduleId, moduleId), eq(modulePrerequisite.prerequisiteModuleId, moduleId)))
    .orderBy(modulePrerequisite.moduleId, modulePrerequisite.prerequisiteModuleId);
  return lockPairs ? query.for("update", { of: modulePrerequisite }) : query;
}

/** A map is immutable once installed. A replacement gets its own linking job even if it reuses the curriculum id. */
export function moduleLinkPairKey(pair: ModuleLinkPair): string {
  return JSON.stringify([pair.target, pair.prerequisite].map((map) => [map.moduleId, map.curriculumId, map.createdAt.toISOString()]));
}

/** The public concept text in this map, in curriculum order. */
export async function listLinkMapConcepts(db: Db, map: LinkMap): Promise<{ id: string; name: string; description: string }[]> {
  return db.select({ id: concept.id, name: concept.name, description: concept.description }).from(moduleConcept)
    .innerJoin(concept, eq(concept.id, moduleConcept.conceptId))
    .where(and(eq(moduleConcept.moduleId, map.moduleId), eq(concept.curriculumId, map.curriculumId)))
    .orderBy(concept.position, concept.id);
}

export interface ModuleLinkProposal {
  conceptId: string;
  prerequisiteConceptId: string;
  confidence: number;
}

type Edge = Pick<ModuleLinkProposal, "conceptId" | "prerequisiteConceptId">;
type Graph = Map<string, Set<string>>;

function addEdge(graph: Graph, { conceptId, prerequisiteConceptId }: Edge): void {
  const prerequisites = graph.get(conceptId) ?? new Set();
  prerequisites.add(prerequisiteConceptId);
  graph.set(conceptId, prerequisites);
}

function reaches(graph: Graph, start: string, target: string): boolean {
  const pending = [start];
  const seen = new Set<string>();
  while (pending.length > 0) {
    const id = pending.pop();
    if (id === undefined || seen.has(id)) continue;
    if (id === target) return true;
    seen.add(id);
    for (const next of graph.get(id) ?? []) pending.push(next);
  }
  return false;
}

/** Validates the batch against current maps and the combined graph, under one lock shared by all link writers. */
export async function storeModuleConceptLinks(db: Db, pair: ModuleLinkPair, proposals: readonly ModuleLinkProposal[], claim?: Pick<JobRow, "id" | "attempts">): Promise<number> {
  const candidates = proposals.filter((link) => link.confidence >= 0.6 && link.confidence <= 1);
  if (candidates.length === 0) return 0;
  return db.transaction(async (tx) => {
    // A lock on just these two modules would miss cycles spanning simultaneous jobs for other pairs.
    await tx.execute(sql`lock table ${crossConceptPrerequisite} in share row exclusive mode`);
    if (claim !== undefined && !(await lockJobAttempt(tx, claim))) return 0;
    const version = moduleLinkPairKey(pair);
    const current = await listReadyModuleLinkPairs(tx, { moduleId: pair.target.moduleId });
    if (!current.some((candidate) => moduleLinkPairKey(candidate) === version)) return 0;

    const targetIds = new Set((await listLinkMapConcepts(tx, pair.target)).map((c) => c.id));
    const prerequisiteIds = new Set((await listLinkMapConcepts(tx, pair.prerequisite)).map((c) => c.id));
    const internal = await tx.select({ conceptId: conceptPrerequisite.conceptId, prerequisiteConceptId: conceptPrerequisite.prerequisiteId })
      .from(conceptPrerequisite).innerJoin(moduleConcept, eq(moduleConcept.conceptId, conceptPrerequisite.conceptId));
    const external = await tx.select().from(crossConceptPrerequisite);
    const combined: Graph = new Map();
    const cross: Graph = new Map();
    for (const edge of internal) addEdge(combined, edge);
    for (const edge of external) {
      addEdge(combined, edge);
      addEdge(cross, edge);
    }

    const accepted: ModuleLinkProposal[] = [];
    const ranked = candidates.filter((link) =>
      targetIds.has(link.conceptId) && prerequisiteIds.has(link.prerequisiteConceptId),
    ).sort((a, b) => b.confidence - a.confidence);
    for (const link of ranked) {
      const existing = cross.get(link.conceptId);
      if ((existing?.size ?? 0) >= 3 || existing?.has(link.prerequisiteConceptId) === true) continue;
      if (reaches(combined, link.prerequisiteConceptId, link.conceptId)) continue;
      addEdge(combined, link);
      addEdge(cross, link);
      accepted.push(link);
    }
    if (accepted.length === 0) return 0;
    await tx.insert(crossConceptPrerequisite).values(accepted.map((link) => ({ ...link, source: "linker" as const })));
    return accepted.length;
  });
}

const prerequisiteConcept = alias(moduleConcept, "prerequisite_concept");

/** Shared links from a concept in this student's module course, with current destination enrolment. */
export async function listExternalPrerequisites(db: Db, userId: string, courseId: string, conceptId: string) {
  return db.select({
    conceptId: concept.id,
    conceptName: concept.name,
    moduleId: module.id,
    moduleCode: module.code,
    canStart: sql<boolean>`${moduleEnrolment.id} is not null`,
  }).from(crossConceptPrerequisite)
    .innerJoin(moduleConcept, eq(moduleConcept.conceptId, crossConceptPrerequisite.conceptId))
    .innerJoin(moduleCourse, eq(moduleCourse.moduleId, moduleConcept.moduleId))
    .innerJoin(prerequisiteConcept, eq(prerequisiteConcept.conceptId, crossConceptPrerequisite.prerequisiteConceptId))
    .innerJoin(modulePrerequisite, and(eq(modulePrerequisite.moduleId, moduleConcept.moduleId), eq(modulePrerequisite.prerequisiteModuleId, prerequisiteConcept.moduleId)))
    .innerJoin(module, eq(module.id, prerequisiteConcept.moduleId))
    .innerJoin(moduleCurriculum, eq(moduleCurriculum.moduleId, module.id))
    .innerJoin(concept, and(eq(concept.id, prerequisiteConcept.conceptId), eq(concept.curriculumId, moduleCurriculum.curriculumId)))
    .leftJoin(moduleEnrolment, and(eq(moduleEnrolment.moduleId, module.id), eq(moduleEnrolment.userId, userId)))
    .where(and(eq(crossConceptPrerequisite.conceptId, conceptId), eq(moduleCourse.courseId, courseId), eq(moduleCourse.userId, userId)))
    .orderBy(sql`${moduleEnrolment.id} is not null desc`, sql`${crossConceptPrerequisite.confidence} desc nulls last`, asc(crossConceptPrerequisite.prerequisiteConceptId));
}
