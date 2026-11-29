import { expect, test } from "bun:test";
import { modulePrerequisites, unilagCs100FirstSemester } from "@tutorio/content";
import { assembleCurriculum } from "@tutorio/core";
import {
  ensureModuleCourse,
  listExternalPrerequisites,
  listModules,
  listReadyModuleLinkPairs,
  seedModulePrerequisites,
  seedModules,
  storeModuleConceptLinks,
  storeModuleMap,
  user,
  type Db,
} from "./index";
import { createTestDb } from "./testing";

async function mapFor(db: Db, moduleId: string, code: string) {
  const slug = `link-fixture-${code.toLowerCase()}`;
  const curriculum = assembleCurriculum({
    slug,
    title: code,
    generation: { domain: "math", topic: code, goal: "exam", level: "intermediate" },
    concepts: Array.from({ length: 6 }, (_, i) => ({
      key: `topic-${String(i + 1)}`,
      name: `Topic ${String(i + 1)}`,
      description: "A prerequisite graph test concept.",
      prerequisite_keys: i === 1 ? ["topic-1"] : [],
      difficulty: 2,
      misconceptions: [],
    })),
    questions: new Map(),
  });
  await storeModuleMap(db, { moduleId, curriculum, builtBy: "alice", builtFrom: { outline: true, syllabusFiles: 0, notesFiles: 0 }, outlineTopics: new Map() });
  return { id: curriculum.id, concept: (n: number) => `${slug}--topic-${String(n)}` };
}

test("link writes keep the combined graph acyclic and cap valid cross-module edges across pairs", async () => {
  const db = await createTestDb();
  await db.insert(user).values({ id: "alice", name: "Alice", email: "alice@example.com" });
  await seedModules(db, unilagCs100FirstSemester);
  await seedModulePrerequisites(db, modulePrerequisites);
  const available = await listModules(db, { institution: "UNILAG", level: 100, semester: "first" });
  const moduleId = (code: string) => {
    const row = available.find((mod) => mod.code === code);
    if (row === undefined) throw new Error(`missing module ${code}`);
    return row.id;
  };
  const staId = moduleId("STA111");
  const cybId = moduleId("LAG-CYB105");
  const mthId = moduleId("MTH101");
  const sta = await mapFor(db, staId, "STA111");
  const cyb = await mapFor(db, cybId, "LAG-CYB105");
  const mth = await mapFor(db, mthId, "MTH101");
  expect((await listReadyModuleLinkPairs(db)).map((pair) => [pair.prerequisite.code, pair.target.code])).toEqual([["STA111", "LAG-CYB105"]]);

  await seedModulePrerequisites(db, [
    ...modulePrerequisites,
    { institution: "UNILAG", code: "STA111", prerequisiteCode: "LAG-CYB105" },
    { institution: "UNILAG", code: "LAG-CYB105", prerequisiteCode: "MTH101" },
  ]);
  const pairs = await listReadyModuleLinkPairs(db);
  const pairFor = (targetId: string, prerequisiteId: string) => {
    const pair = pairs.find((candidate) => candidate.target.moduleId === targetId && candidate.prerequisite.moduleId === prerequisiteId);
    if (pair === undefined) throw new Error("missing module pair");
    return pair;
  };
  const cybFromSta = pairFor(cybId, staId);
  const staFromCyb = pairFor(staId, cybId);
  const cybFromMth = pairFor(cybId, mthId);
  const edge = (conceptId: string, prerequisiteConceptId: string, confidence = 0.8) => ({ conceptId, prerequisiteConceptId, confidence });

  // Each proposal is valid alone. Together they close a cycle through both modules' local prerequisites.
  const cyclicWrites = await Promise.all([
    storeModuleConceptLinks(db, cybFromSta, [edge(cyb.concept(1), sta.concept(2))]),
    storeModuleConceptLinks(db, staFromCyb, [edge(sta.concept(1), cyb.concept(2))]),
  ]);
  expect(cyclicWrites.toSorted()).toEqual([0, 1]);

  const target = cyb.concept(5);
  expect(await storeModuleConceptLinks(db, cybFromSta, [
    edge(target, sta.concept(3), 0.9),
    edge(target, sta.concept(4), 0.6),
    edge(target, sta.concept(5), 0.59),
    edge(target, sta.concept(6), 1.1),
    edge(target, mth.concept(1)),
    edge(cyb.concept(99), sta.concept(2)),
    edge(target, sta.concept(99)),
    edge(target, sta.concept(3)),
  ])).toBe(2);
  expect(await storeModuleConceptLinks(db, cybFromMth, [edge(target, mth.concept(1)), edge(target, mth.concept(2), 0.9)])).toBe(1);
  const courseId = await ensureModuleCourse(db, "alice", cybId, cyb.id);
  expect((await listExternalPrerequisites(db, "alice", courseId, target)).map((link) => link.conceptId).sort())
    .toEqual([mth.concept(2), sta.concept(3), sta.concept(4)].sort());
});
