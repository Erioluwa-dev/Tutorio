import { examReadiness, semesterPlan, type ModulePlanInput } from "@tutorio/core";
import { listEnrolments, listExams, type Db } from "@tutorio/db";
import { moduleBlueprint } from "@tutorio/learning";
import type { ModuleService } from "@tutorio/learning";
import type { ModuleReadiness } from "../../_components/readiness";

/** One module's concepts with blueprint weights and verified mastery, or null while its map is not ready. */
async function modulePlanInput(db: Db, modules: ModuleService, userId: string, mod: { id: string; code: string; title: string; units: number | null }, examAt: Date | null): Promise<ModulePlanInput | null> {
  const view = await modules.getModuleMap(userId, mod.id);
  if (!view.ok || view.value.status !== "ready") return null;
  const blueprint = await moduleBlueprint(db, userId, mod.id);
  const weights = new Map(blueprint.concepts.map((concept) => [concept.conceptId, concept.weight]));
  return {
    moduleId: mod.id,
    code: mod.code,
    title: mod.title,
    units: mod.units,
    examAt,
    concepts: view.value.concepts.map((concept) => ({ conceptId: concept.conceptId, name: concept.name, weight: weights.get(concept.conceptId) ?? 0, state: concept.state })),
  };
}

/** Loads the canonical ranked study plan and per-module exam readiness for this student's enrolled modules and confirmed dates. */
export async function loadSemesterPlan(db: Db, modules: ModuleService, userId: string, now: Date) {
  const [enrolments, exams] = await Promise.all([listEnrolments(db, userId), listExams(db, userId)]);
  const examByModule = new Map(exams.map(({ module, exam }) => [module.id, exam.examAt]));
  const inputs = (await Promise.all(enrolments.map(({ module: mod }) => modulePlanInput(db, modules, userId, mod, examByModule.get(mod.id) ?? null))))
    .filter((input): input is ModulePlanInput => input !== null);
  const plan = semesterPlan(inputs, now);
  const readiness: ModuleReadiness[] = inputs.map((input) => ({ moduleId: input.moduleId, code: input.code, readiness: examReadiness(input, now) }));
  return { ...plan, readiness, enrolments, exams };
}

/** Readiness for one enrolled module, or null when it is not enrolled or its map is not ready. */
export async function loadModuleReadiness(db: Db, modules: ModuleService, userId: string, moduleId: string, now: Date): Promise<ModuleReadiness | null> {
  const [enrolments, exams] = await Promise.all([listEnrolments(db, userId), listExams(db, userId)]);
  const mod = enrolments.find((enrolment) => enrolment.module.id === moduleId)?.module;
  if (mod === undefined) return null;
  const input = await modulePlanInput(db, modules, userId, mod, exams.find((row) => row.module.id === moduleId)?.exam.examAt ?? null);
  return input === null ? null : { moduleId, code: input.code, readiness: examReadiness(input, now) };
}
