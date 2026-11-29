import { semesterPlan, type PlanPick } from "@tutorio/core";
import { listEnrolments, listExams, type Db } from "@tutorio/db";
import { moduleBlueprint } from "@tutorio/learning";
import type { ModuleService } from "@tutorio/learning";

/** Loads only this student's enrolled modules, confirmed exam dates, blueprint and mastery. */
export async function loadSemesterStartHere(db: Db, modules: ModuleService, userId: string, now: Date): Promise<PlanPick | null> {
  return (await loadSemesterPlan(db, modules, userId, now)).startHere;
}

/** Loads the canonical ranked study plan for this student's enrolled modules and confirmed dates. */
export async function loadSemesterPlan(db: Db, modules: ModuleService, userId: string, now: Date) {
  const [enrolments, exams] = await Promise.all([listEnrolments(db, userId), listExams(db, userId)]);
  const examByModule = new Map(exams.map(({ module, exam }) => [module.id, exam.examAt]));
  const inputs = await Promise.all(enrolments.map(async ({ module: mod }) => {
    const view = await modules.getModuleMap(userId, mod.id);
    if (!view.ok || view.value.status !== "ready") return null;
    const blueprint = await moduleBlueprint(db, userId, mod.id);
    const weights = new Map(blueprint.concepts.map((concept) => [concept.conceptId, concept.weight]));
    return {
      moduleId: mod.id,
      code: mod.code,
      title: mod.title,
      units: mod.units,
      examAt: examByModule.get(mod.id) ?? null,
      concepts: view.value.concepts.map((concept) => ({ conceptId: concept.conceptId, name: concept.name, weight: weights.get(concept.conceptId) ?? 0, state: concept.state })),
    };
  }));
  const plan = semesterPlan(inputs.filter((input): input is NonNullable<typeof input> => input !== null), now);
  return { ...plan, enrolments, exams };
}
