import { describe, expect, test } from "bun:test";
import { recursionCurriculum, unilagCs100FirstSemester } from "@tutorio/content";
import { eq } from "drizzle-orm";
import {
  classDrop,
  classDropTopic,
  concept,
  createClassDrop,
  createMaterialUpload,
  enrolInModule,
  getDropAnalysis,
  getDropTopicOwnerDrop,
  insertMaterialChunkConcepts,
  insertMaterialChunks,
  listDropPassages,
  listModules,
  listUnanalysedReadyDrops,
  replaceDropAnalysis,
  seedCurriculum,
  seedModules,
  setClassDropStatus,
  setDropTopicStatus,
  user,
  type Db,
} from "./index";
import { createTestDb } from "./testing";

const NOW = new Date("2026-11-07T12:00:00Z");

async function setup(): Promise<{ db: Db; mth: string; concepts: string[] }> {
  const db = await createTestDb();
  await seedModules(db, unilagCs100FirstSemester);
  await seedCurriculum(db, recursionCurriculum);
  await db.insert(user).values([
    { id: "alice", name: "Alice", email: "alice@example.com" },
    { id: "bob", name: "Bob", email: "bob@example.com" },
  ]);
  const mth = (await listModules(db, { institution: "UNILAG", level: 100, semester: "first" })).find((m) => m.code === "MTH101")?.id ?? "";
  for (const u of ["alice", "bob"]) await enrolInModule(db, u, mth);
  const concepts = (await db.select({ id: concept.id }).from(concept).limit(2)).map((c) => c.id);
  return { db, mth, concepts };
}

async function drop(db: Db, userId: string, mth: string, id: string, texts: string[]): Promise<string[]> {
  await createClassDrop(db, userId, { id, moduleId: mth, title: "Week 3", takenOn: "2026-11-03" }, NOW);
  const upload = await createMaterialUpload(db, userId, { id: `up-${id}`, kind: "notes", fileName: "n.txt", mimeType: "text/plain", sizeBytes: 1, storageKey: `k-${id}`, moduleId: mth, dropId: id, dropPosition: 0 }, NOW);
  const ids = texts.map((_, i) => `${id}-c${String(i)}`);
  await insertMaterialChunks(db, userId, upload?.id ?? "", { moduleId: mth }, texts.map((text, i) => ({ id: ids[i] ?? "", position: i, text, origin: "transcribed" as const })));
  return ids;
}

describe("drop analysis repo (CD-004)", () => {
  test("listDropPassages returns the owner's passages and links only", async () => {
    const { db, mth, concepts } = await setup();
    const ids = await drop(db, "alice", mth, "d1", ["one", "two"]);
    await insertMaterialChunkConcepts(db, "alice", [{ chunkId: ids[0] ?? "", conceptId: concepts[0] ?? "" }]);
    const mine = await listDropPassages(db, "alice", "d1");
    expect(mine.passages.map((p) => p.text)).toEqual(["one", "two"]);
    expect(mine.links).toEqual([{ chunkId: ids[0] ?? "", conceptId: concepts[0] ?? "" }]);
    expect(await listDropPassages(db, "bob", "d1")).toEqual({ passages: [], links: [] });
  });

  test("replaceDropAnalysis is owner-scoped, ignores foreign passages, and keeps decided topics", async () => {
    const { db, mth, concepts } = await setup();
    const ids = await drop(db, "alice", mth, "d1", ["one", "two"]);
    const bobIds = await drop(db, "bob", mth, "d2", ["bob one"]);
    const input = {
      concepts: [{ conceptId: concepts[0] ?? "", role: "covered" as const, chunkCount: 1 }],
      topics: [{ name: "Graphs", description: "d", chunkIds: [ids[0] ?? "", bobIds[0] ?? ""] }, { name: "Foreign", description: "d", chunkIds: [bobIds[0] ?? ""] }],
    };
    expect(await replaceDropAnalysis(db, "bob", "d1", input, NOW)).toBe(false);
    expect((await getDropAnalysis(db, "alice", "d1"))?.analysedAt).toBeNull();
    expect(await replaceDropAnalysis(db, "alice", "d1", input, NOW)).toBe(true);
    const first = await getDropAnalysis(db, "alice", "d1");
    expect(first?.analysedAt).toEqual(NOW);
    expect(first?.topics).toMatchObject([{ name: "Graphs", status: "proposed", chunkCount: 1 }]);
    expect(await getDropAnalysis(db, "bob", "d1")).toBeNull();

    await setDropTopicStatus(db, "alice", first?.topics[0]?.id ?? "", "accepted");
    await replaceDropAnalysis(db, "alice", "d1", { concepts: [], topics: [{ name: "graphs", description: "again", chunkIds: [ids[1] ?? ""] }, { name: "Sorting", description: "d", chunkIds: [ids[1] ?? ""] }] }, new Date(NOW.getTime() + 1000));
    const second = await getDropAnalysis(db, "alice", "d1");
    expect(second?.concepts).toEqual([]);
    expect(second?.topics.map((t) => [t.name, t.status])).toEqual([["Graphs", "accepted"], ["Sorting", "proposed"]]);
  });

  test("a topic moves from proposed to accepted or dismissed once, for its owner only", async () => {
    const { db, mth } = await setup();
    const ids = await drop(db, "alice", mth, "d1", ["one"]);
    const topics = ["A", "B"].map((name) => ({ name, description: "d", chunkIds: [ids[0] ?? ""] }));
    await replaceDropAnalysis(db, "alice", "d1", { concepts: [], topics }, NOW);
    const [a, b] = (await getDropAnalysis(db, "alice", "d1"))?.topics ?? [];
    expect(await setDropTopicStatus(db, "bob", a?.id ?? "", "accepted")).toBe(false);
    expect(await getDropTopicOwnerDrop(db, "bob", a?.id ?? "")).toBeNull();
    expect(await getDropTopicOwnerDrop(db, "alice", a?.id ?? "")).toEqual({ dropId: "d1" });
    expect(await setDropTopicStatus(db, "alice", a?.id ?? "", "accepted")).toBe(true);
    expect(await setDropTopicStatus(db, "alice", a?.id ?? "", "dismissed")).toBe(false);
    expect(await setDropTopicStatus(db, "alice", b?.id ?? "", "dismissed")).toBe(true);
    expect(await setDropTopicStatus(db, "alice", b?.id ?? "", "accepted")).toBe(false);
    const rows = await db.select({ status: classDropTopic.status }).from(classDropTopic).where(eq(classDropTopic.dropId, "d1"));
    expect(rows.map((r) => r.status).sort()).toEqual(["accepted", "dismissed"]);
  });

  test("listUnanalysedReadyDrops finds ready, never-analysed drops of one student and module", async () => {
    const { db, mth } = await setup();
    await drop(db, "alice", mth, "d1", ["x"]);
    await drop(db, "alice", mth, "d2", ["x"]);
    await drop(db, "alice", mth, "d3", ["x"]);
    await drop(db, "bob", mth, "d4", ["x"]);
    for (const [u, d] of [["alice", "d1"], ["alice", "d2"], ["bob", "d4"]] as const) await setClassDropStatus(db, u, d, "ready", NOW);
    await db.update(classDrop).set({ analysedAt: NOW }).where(eq(classDrop.id, "d2"));
    expect(await listUnanalysedReadyDrops(db, "alice", mth)).toEqual(["d1"]);
    expect(await listUnanalysedReadyDrops(db, "bob", mth)).toEqual(["d4"]);
  });
});
