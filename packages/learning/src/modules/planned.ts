import type { Concept, Curriculum, PlannedConcept } from "@tutorio/core";
import type { ModuleRow } from "@tutorio/db";

/** Catalogue modules are shared, so institution and code name the map. */
export const moduleSlug = (mod: Pick<ModuleRow, "institution" | "code">): string =>
  `mod-${mod.institution}-${mod.code}`
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");

/** The planner's view of a stored concept, recovered from its namespaced ids. */
export function plannedFromCurriculum(curriculum: Curriculum, concept: Concept): PlannedConcept {
  const prefix = `${curriculum.slug}--`;
  const misPrefix = `${concept.id}--mis-`;
  return {
    key: concept.id.slice(prefix.length),
    name: concept.name,
    description: concept.description,
    prerequisite_keys: concept.prerequisite_concept_ids.map((p) => p.slice(prefix.length)),
    difficulty: concept.difficulty,
    misconceptions: curriculum.misconceptions
      .filter((m) => m.concept_id === concept.id && m.id.startsWith(misPrefix))
      .map((m) => ({ key: m.id.slice(misPrefix.length), description: m.description })),
  };
}

/** A student's own module: institution and code can repeat across students, so the module id names its private map. */
export const customModuleSlug = (moduleId: string): string => `mod-custom-${moduleId}`.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
