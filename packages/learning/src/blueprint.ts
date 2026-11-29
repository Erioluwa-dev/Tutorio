import { computeBlueprint, type BlueprintItem } from "@tutorio/core";
import { listModuleConcepts, listVisibleBlueprintItems, type Db } from "@tutorio/db";

/** Recomputes the current student's blueprint from their visible, confirmed past-paper items. */
export async function moduleBlueprint(db: Db, userId: string, moduleId: string) {
  const [concepts, items] = await Promise.all([
    listModuleConcepts(db, moduleId),
    listVisibleBlueprintItems(db, userId, moduleId),
  ]);
  const input: BlueprintItem[] = items.map((item) => ({
    questionId: item.questionId,
    conceptIds: item.conceptIds,
    marks: item.marks,
    itemType: item.itemType,
    year: item.year,
    paperKey: item.paperKey,
  }));
  return computeBlueprint(input, concepts.map((concept) => concept.conceptId));
}
