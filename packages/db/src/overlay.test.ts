import { describe, expect, test } from "bun:test";
import { recursionCurriculum, unilagCs100FirstSemester } from "@tutorio/content";
import { and, eq } from "drizzle-orm";
import {
  acceptDropTopic,
  adminOverview,
  classDropTopic,
  concept,
  conceptGenerationState,
  course,
  courseGenerationAttempt,
  createClassDrop,
  createMaterialUpload,
  curriculum,
  curriculumAlias,
  deleteClassDrop,
  enrolInModule,
  getDropAnalysis,
  getOverlayConcept,
  insertMaterialChunks,
  listCourses,
  listModuleConcepts,
  listModules,
  listOverlayConcepts,
  listOverlayPrerequisites,
  loadCurriculum,
  MAX_ACCEPTED_TOPICS_PER_DAY,
  materialChunkConcept,
  moduleCurriculum,
  moduleOverlay,
  replaceDropAnalysis,
  seedModules,
  storeModuleMap,
  user,
  type Db,
} from "./index";
import { createTestDb } from "./testing";

const NOW = new Date("2026-11-07T12:00:00Z");

async function setup(): Promise<{ db: Db; mth: string; shared: string[] }> {
  const db = await createTestDb();
  await seedModules(db, unilagCs100FirstSemester);
  await db.insert(user).values([
    { id: "alice", name: "Alice", email: "alice@example.com" },
    { id: "bob", name: "Bob", email: "bob@example.com" },
  ]);
  const mth = (await listModules(db, { institution: "UNILAG", level: 100, semester: "first" })).find((m) => m.code === "MTH101")?.id ?? "";
  for (const u of ["alice", "bob"]) await enrolInModule(db, u, mth);
  const generation = { domain: "mathematics" } as unknown as NonNullable<typeof recursionCurriculum.generation>;
  await storeModuleMap(db, { moduleId: mth, curriculum: { ...recursionCurriculum, generation }, builtBy: "alice", builtFrom: { outline: true, syllabusFiles: 0, notesFiles: 0 }, outlineTopics: new Map() });
  return { db, mth, shared: recursionCurriculum.concepts.map((c) => c.id) };
}

/** A drop with `n` proposed topics, each citing its own passage; the first shared concept is covered. */
async function dropWithTopics(db: Db, userId: string, mth: string, dropId: string, n: number, covered: string): Promise<string[]> {
  await createClassDrop(db, userId, { id: dropId, moduleId: mth, title: "Week 3", takenOn: "2026-11-03" }, NOW);
  const upload = await createMaterialUpload(db, userId, { id: `up-${dropId}`, kind: "notes", fileName: "n.txt", mimeType: "text/plain", sizeBytes: 1, storageKey: `k-${dropId}`, moduleId: mth, dropId, dropPosition: 0 }, NOW);
  const chunkIds = Array.from({ length: n }, (_, i) => `${dropId}-c${String(i)}`);
  await insertMaterialChunks(db, userId, upload?.id ?? "", { moduleId: mth }, chunkIds.map((id, i) => ({ id, position: i, text: `passage ${String(i)}`, origin: "transcribed" as const })));
  await replaceDropAnalysis(db, userId, dropId, {
    concepts: [{ conceptId: covered, role: "covered", chunkCount: 1 }],
    topics: chunkIds.map((id, i) => ({ name: `Topic ${dropId} ${String(i)}`, description: `About ${String(i)}`, chunkIds: [id] })),
  }, NOW);
  return (await getDropAnalysis(db, userId, dropId))?.topics.map((t) => t.id) ?? [];
}

describe("accepting a topic makes a private concept (CD-005, D-42)", () => {
  test("creates the concept, prerequisites and grounding; shared map is untouched; accepting twice is one concept", async () => {
    const { db, mth, shared } = await setup();
    const before = { concepts: await listModuleConcepts(db, mth), cur: await loadCurriculum(db, recursionCurriculum.slug) };
    const [t1] = await dropWithTopics(db, "alice", mth, "d1", 2, shared[0] ?? "");
    const first = await acceptDropTopic(db, "alice", t1 ?? "", NOW);
    expect(first.ok && first.created).toBe(true);
    const again = await acceptDropTopic(db, "alice", t1 ?? "", NOW);
    expect(again).toEqual(first.ok ? { ...first, created: false } : first);
    if (!first.ok) throw new Error("not accepted");

    const [row] = await db.select().from(concept).where(eq(concept.id, first.conceptId));
    const [topicRow] = await db.select().from(classDropTopic).where(eq(classDropTopic.id, t1 ?? ""));
    expect(row?.name).toBe(topicRow?.name);
    expect(row?.description).toBe(topicRow?.description);
    expect(await db.select().from(concept).where(eq(concept.curriculumId, row?.curriculumId ?? ""))).toHaveLength(1);
    expect((await db.select().from(classDropTopic).where(eq(classDropTopic.id, t1 ?? "")))[0]?.conceptId).toBe(first.conceptId);
    expect(await listOverlayPrerequisites(db, "alice", first.conceptId)).toEqual([shared[0] ?? ""]);
    expect(await db.select().from(materialChunkConcept).where(eq(materialChunkConcept.conceptId, first.conceptId))).toHaveLength(1);
    expect((await db.select().from(conceptGenerationState).where(eq(conceptGenerationState.conceptId, first.conceptId)))[0]?.status).toBe("pending");

    // The shared module map and curriculum are exactly as they were.
    expect(await listModuleConcepts(db, mth)).toEqual(before.concepts);
    expect(await loadCurriculum(db, recursionCurriculum.slug)).toEqual(before.cur);
    expect((await db.select().from(moduleCurriculum).where(eq(moduleCurriculum.moduleId, mth))).length).toBe(1);
  });

  test("one overlay curriculum and course per student and module, reused, also under concurrent accepts", async () => {
    const { db, mth, shared } = await setup();
    const topics = await dropWithTopics(db, "alice", mth, "d1", 3, shared[0] ?? "");
    const results = await Promise.all(topics.map((t) => acceptDropTopic(db, "alice", t, NOW)));
    expect(results.every((r) => r.ok)).toBe(true);
    expect(await db.select().from(moduleOverlay)).toHaveLength(1);
    const owned = await db.select().from(curriculum).where(eq(curriculum.ownerUserId, "alice"));
    expect(owned).toHaveLength(1);
    expect(await db.select().from(concept).where(eq(concept.curriculumId, owned[0]?.id ?? ""))).toHaveLength(3);
    expect(await db.select().from(course).where(and(eq(course.userId, "alice"), eq(course.curriculumId, owned[0]?.id ?? "")))).toHaveLength(1);
  });

  test("daily cap: a clear refusal at the limit, none for accepting an already accepted topic", async () => {
    const { db, mth, shared } = await setup();
    const topics = await dropWithTopics(db, "alice", mth, "d1", MAX_ACCEPTED_TOPICS_PER_DAY + 1, shared[0] ?? "");
    for (const t of topics.slice(0, MAX_ACCEPTED_TOPICS_PER_DAY)) expect((await acceptDropTopic(db, "alice", t, NOW)).ok).toBe(true);
    const last = topics[MAX_ACCEPTED_TOPICS_PER_DAY] ?? "";
    expect(await acceptDropTopic(db, "alice", last, NOW)).toEqual({ ok: false, code: "daily_cap" });
    expect((await db.select().from(classDropTopic).where(eq(classDropTopic.id, last)))[0]?.status).toBe("proposed");
    expect((await acceptDropTopic(db, "alice", topics[0] ?? "", NOW)).ok).toBe(true);
    expect((await acceptDropTopic(db, "alice", last, new Date(NOW.getTime() + 25 * 3600_000))).ok).toBe(true);
  });

  test("another student cannot accept or read it; dismissed topics cannot be accepted", async () => {
    const { db, mth, shared } = await setup();
    const [t1, t2] = await dropWithTopics(db, "alice", mth, "d1", 2, shared[0] ?? "");
    expect(await acceptDropTopic(db, "bob", t1 ?? "", NOW)).toEqual({ ok: false, code: "not_found" });
    const accepted = await acceptDropTopic(db, "alice", t1 ?? "", NOW);
    if (!accepted.ok) throw new Error("not accepted");
    expect(await getOverlayConcept(db, "alice", accepted.conceptId)).not.toBeNull();
    expect(await getOverlayConcept(db, "bob", accepted.conceptId)).toBeNull();
    expect(await listOverlayPrerequisites(db, "bob", accepted.conceptId)).toEqual([]);
    await db.update(classDropTopic).set({ status: "dismissed" }).where(eq(classDropTopic.id, t2 ?? ""));
    expect(await acceptDropTopic(db, "alice", t2 ?? "", NOW)).toEqual({ ok: false, code: "not_found" });
  });

  test("lists a student's own extra topics for a module in the order they were accepted, and nobody else's", async () => {
    const { db, mth, shared } = await setup();
    const [t1, t2] = await dropWithTopics(db, "alice", mth, "d1", 2, shared[0] ?? "");
    expect(await listOverlayConcepts(db, "alice", mth)).toEqual([]);
    const first = await acceptDropTopic(db, "alice", t1 ?? "", NOW);
    const second = await acceptDropTopic(db, "alice", t2 ?? "", NOW);
    if (!first.ok || !second.ok) throw new Error("not accepted");
    const listed = await listOverlayConcepts(db, "alice", mth);
    expect(listed.map((c) => c.conceptId)).toEqual([first.conceptId, second.conceptId]);
    expect(await listOverlayConcepts(db, "bob", mth)).toEqual([]);
    expect(await listOverlayConcepts(db, "alice", "another-module")).toEqual([]);
  });

  test("the overlay is invisible to course lists, admin counts, quota attempts and aliases", async () => {
    const { db, mth, shared } = await setup();
    const [t1] = await dropWithTopics(db, "alice", mth, "d1", 1, shared[0] ?? "");
    const coursesBefore = (await listCourses(db, "alice")).length;
    const adminBefore = (await adminOverview(db, new Date(0))).courses;
    await acceptDropTopic(db, "alice", t1 ?? "", NOW);
    expect(await listCourses(db, "alice")).toHaveLength(coursesBefore);
    expect((await adminOverview(db, new Date(0))).courses).toBe(adminBefore);
    expect(await db.select().from(courseGenerationAttempt)).toHaveLength(0);
    expect(await db.select().from(curriculumAlias).innerJoin(curriculum, eq(curriculum.id, curriculumAlias.curriculumId)).where(eq(curriculum.ownerUserId, "alice"))).toHaveLength(0);
  });

  test("deleting the drop keeps the concept and its prerequisites, and drops the grounding links", async () => {
    const { db, mth, shared } = await setup();
    const [t1] = await dropWithTopics(db, "alice", mth, "d1", 1, shared[0] ?? "");
    const accepted = await acceptDropTopic(db, "alice", t1 ?? "", NOW);
    if (!accepted.ok) throw new Error("not accepted");
    await deleteClassDrop(db, "alice", "d1", NOW);
    expect(await getOverlayConcept(db, "alice", accepted.conceptId)).not.toBeNull();
    expect(await listOverlayPrerequisites(db, "alice", accepted.conceptId)).toEqual([shared[0] ?? ""]);
    expect(await db.select().from(materialChunkConcept).where(eq(materialChunkConcept.conceptId, accepted.conceptId))).toHaveLength(0);
  });
});
