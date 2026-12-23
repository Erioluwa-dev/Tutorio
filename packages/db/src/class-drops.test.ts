import { describe, expect, test } from "bun:test";
import { recursionCurriculum, unilagCs100FirstSemester } from "@tutorio/content";
import { eq } from "drizzle-orm";
import {
  classDrop,
  copyUploadChunks,
  insertMaterialChunkConcepts,
  insertMaterialChunkPages,
  insertMaterialChunks,
  listMaterialChunks,
  concept,
  addUploadToDrop,
  createClassDrop,
  createMaterialUpload,
  deleteClassDrop,
  enrolInModule,
  findUploadByContentHash,
  getClassDrop,
  getDropSheet,
  listClassDrops,
  listDropGroundingChunks,
  upsertDropSheet,
  updateMaterialUpload,
  listDropUploads,
  listMaterialUploads,
  listModules,
  materialUpload,
  nextDropPosition,
  refreshClassDropStatus,
  seedCurriculum,
  seedModules,
  setClassDropStatus,
  user,
  type Db,
} from "./index";
import { createTestDb } from "./testing";

const NOW = new Date("2026-11-07T12:00:00Z");
const FIRST = { institution: "UNILAG", level: 100, semester: "first" } as const;

async function setup(): Promise<{ db: Db; mth: string; phy: string }> {
  const db = await createTestDb();
  await seedModules(db, unilagCs100FirstSemester);
  await db.insert(user).values([
    { id: "alice", name: "Alice", email: "alice@example.com" },
    { id: "bob", name: "Bob", email: "bob@example.com" },
  ]);
  const modules = await listModules(db, FIRST);
  const idOf = (code: string): string => modules.find((m) => m.code === code)?.id ?? "";
  const mth = idOf("MTH101");
  const phy = idOf("PHY101");
  for (const u of ["alice", "bob"]) {
    await enrolInModule(db, u, mth);
  }
  return { db, mth, phy };
}

const drop = (id: string, moduleId: string, over: Partial<{ title: string; takenOn: string }> = {}) => ({ id, moduleId, title: "Week 3", takenOn: "2026-11-03", ...over });
let n = 0;
const file = (dropId: string, moduleId: string, over: Record<string, unknown> = {}) => ({
  id: `u${String((n += 1))}`,
  kind: "notes" as const,
  fileName: "board.png",
  mimeType: "image/png",
  sizeBytes: 10,
  storageKey: `k${String(n)}`,
  moduleId,
  dropId,
  ...over,
});

describe("class drops", () => {
  test("a drop needs enrolment, belongs to its student, and is invisible to others", async () => {
    const { db, mth, phy } = await setup();
    expect(await createClassDrop(db, "alice", drop("d0", phy), NOW)).toBeNull();
    const row = await createClassDrop(db, "alice", drop("d1", mth), NOW);
    expect(row).toMatchObject({ id: "d1", userId: "alice", moduleId: mth, title: "Week 3", takenOn: "2026-11-03", status: "processing" });
    expect(await getClassDrop(db, "alice", "d1")).not.toBeNull();
    expect(await getClassDrop(db, "bob", "d1")).toBeNull();
    expect(await listClassDrops(db, "bob", mth)).toEqual([]);
    expect((await listClassDrops(db, "alice", mth)).map((d) => d.id)).toEqual(["d1"]);
  });

  test("drops list newest class first", async () => {
    const { db, mth } = await setup();
    await createClassDrop(db, "alice", drop("old", mth, { takenOn: "2026-10-01" }), NOW);
    await createClassDrop(db, "alice", drop("new", mth, { takenOn: "2026-11-05" }), NOW);
    expect((await listClassDrops(db, "alice", mth)).map((d) => d.id)).toEqual(["new", "old"]);
  });

  test("files join a drop in order; a foreign or mismatched drop is refused", async () => {
    const { db, mth, phy } = await setup();
    await createClassDrop(db, "alice", drop("d1", mth), NOW);
    expect(await nextDropPosition(db, "alice", "d1")).toBe(0);
    const a = await createMaterialUpload(db, "alice", { ...file("d1", mth), dropPosition: 0, contentHash: "h1" }, NOW);
    const b = await createMaterialUpload(db, "alice", { ...file("d1", mth), dropPosition: 1 }, NOW);
    expect(a).toMatchObject({ dropId: "d1", dropPosition: 0, contentHash: "h1" });
    expect(b?.dropPosition).toBe(1);
    expect(await nextDropPosition(db, "alice", "d1")).toBe(2);
    expect((await listDropUploads(db, "alice", ["d1"])).map((u) => u.id)).toEqual([a?.id ?? "", b?.id ?? ""]);
    expect(await listDropUploads(db, "bob", ["d1"])).toEqual([]);
    // Bob cannot attach to Alice's drop, and a drop cannot hold a file of another module.
    expect(await createMaterialUpload(db, "bob", { ...file("d1", mth), dropPosition: 2 }, NOW)).toBeNull();
    await enrolInModule(db, "alice", phy);
    expect(await createMaterialUpload(db, "alice", { ...file("d1", phy), dropPosition: 2 }, NOW)).toBeNull();
  });

  test("an identical picture is found by hash within the same student and module only", async () => {
    const { db, mth, phy } = await setup();
    await createClassDrop(db, "alice", drop("d1", mth), NOW);
    const a = await createMaterialUpload(db, "alice", { ...file("d1", mth), dropPosition: 0, contentHash: "h1" }, NOW);
    expect((await findUploadByContentHash(db, "alice", mth, "h1"))?.id).toBe(a?.id ?? "");
    expect(await findUploadByContentHash(db, "alice", mth, "other")).toBeNull();
    expect(await findUploadByContentHash(db, "bob", mth, "h1")).toBeNull();
    expect(await findUploadByContentHash(db, "alice", phy, "h1")).toBeNull();
  });

  test("copyUploadChunks gives the new upload its own passages, page ranges and concept links", async () => {
    const { db, mth } = await setup();
    await createClassDrop(db, "alice", drop("d1", mth), NOW);
    await seedCurriculum(db, recursionCurriculum);
    const [c] = await db.select({ id: concept.id }).from(concept).limit(1);
    const a = await createMaterialUpload(db, "alice", { ...file("d1", mth), dropPosition: 0 }, NOW);
    const b = await createMaterialUpload(db, "alice", { ...file("d1", mth), dropPosition: 1 }, NOW);
    await insertMaterialChunks(db, "alice", a?.id ?? "", { moduleId: mth }, [
      { id: "ca1", position: 0, text: "first", origin: "transcribed" },
      { id: "ca2", position: 1, text: "second", origin: "ai_described" },
    ]);
    await insertMaterialChunkPages(db, [{ chunkId: "ca1", pageFrom: 2, pageTo: 3 }]);
    await insertMaterialChunkConcepts(db, "alice", [{ chunkId: "ca2", conceptId: c?.id ?? "" }]);
    expect(await copyUploadChunks(db, "alice", a?.id ?? "", b?.id ?? "", mth)).toEqual({ chunks: 2, mapped: 1 });
    const copy = await listMaterialChunks(db, "alice", b?.id ?? "");
    expect(copy.map((x) => [x.position, x.text, x.origin])).toEqual([[0, "first", "transcribed"], [1, "second", "ai_described"]]);
    expect(copy.every((x) => x.id !== "ca1" && x.id !== "ca2")).toBe(true);
    // The original keeps its own rows, and a stranger copies nothing.
    expect(await listMaterialChunks(db, "alice", a?.id ?? "")).toHaveLength(2);
    expect(await copyUploadChunks(db, "bob", a?.id ?? "", b?.id ?? "", mth)).toEqual({ chunks: 0, mapped: 0 });
  });

  test("files added together to one drop take distinct places and never pass the cap", async () => {
    const { db, mth } = await setup();
    await createClassDrop(db, "alice", drop("d1", mth), NOW);
    const results = await Promise.all(
      Array.from({ length: 8 }, () => {
        const { dropId: _unused, ...input } = file("d1", mth);
        return addUploadToDrop(db, "alice", "d1", 5, input, NOW);
      }),
    );
    const added = results.filter((r) => r !== null && r !== "full");
    expect(added).toHaveLength(5);
    expect(results.filter((r) => r === "full")).toHaveLength(3);
    const places = (await listDropUploads(db, "alice", ["d1"])).map((u) => u.dropPosition);
    expect(places).toEqual([0, 1, 2, 3, 4]);
    const { dropId: _other, ...foreign } = file("d1", mth);
    expect(await addUploadToDrop(db, "bob", "d1", 5, foreign, NOW)).toBeNull();
  });

  test("only one of two concurrent refreshes reports the change to ready", async () => {
    const { db, mth } = await setup();
    await createClassDrop(db, "alice", drop("d1", mth), NOW);
    const staleBefore = new Date(NOW.getTime() - 60_000);
    const a = await createMaterialUpload(db, "alice", { ...file("d1", mth), dropPosition: 0 }, NOW);
    await db.update(materialUpload).set({ status: "ready" }).where(eq(materialUpload.id, a?.id ?? ""));
    const results = await Promise.all([
      refreshClassDropStatus(db, "alice", "d1", staleBefore, NOW),
      refreshClassDropStatus(db, "alice", "d1", staleBefore, NOW),
    ]);
    expect(results.filter((r) => r.changed)).toHaveLength(1);
  });

  test("status turns ready once no file is still processing, and ignores stale ones", async () => {
    const { db, mth } = await setup();
    await createClassDrop(db, "alice", drop("d1", mth), NOW);
    const staleBefore = new Date(NOW.getTime() - 60_000);
    // An empty drop has nothing to analyse yet.
    expect(await refreshClassDropStatus(db, "alice", "d1", staleBefore, NOW)).toEqual({ status: "processing", changed: false });
    const a = await createMaterialUpload(db, "alice", { ...file("d1", mth), dropPosition: 0 }, NOW);
    expect(await refreshClassDropStatus(db, "alice", "d1", staleBefore, NOW)).toEqual({ status: "processing", changed: false });
    await db.update(materialUpload).set({ status: "failed" }).where(eq(materialUpload.id, a?.id ?? ""));
    expect(await refreshClassDropStatus(db, "alice", "d1", staleBefore, NOW)).toEqual({ status: "ready", changed: true });
    expect(await refreshClassDropStatus(db, "alice", "d1", staleBefore, NOW)).toEqual({ status: "ready", changed: false });
    expect(await setClassDropStatus(db, "alice", "d1", "processing", NOW)).toBe(true);
    expect(await setClassDropStatus(db, "bob", "d1", "ready", NOW)).toBe(false);
    // A file stuck in processing past the stale cut-off no longer holds the drop back.
    await db.update(materialUpload).set({ status: "processing" }).where(eq(materialUpload.id, a?.id ?? ""));
    expect((await refreshClassDropStatus(db, "alice", "d1", new Date(NOW.getTime() + 1000), NOW)).status).toBe("ready");
  });

  test("deleting a drop removes its files' rows and returns their storage keys; only the owner can", async () => {
    const { db, mth } = await setup();
    await createClassDrop(db, "alice", drop("d1", mth), NOW);
    await createClassDrop(db, "alice", drop("d2", mth), NOW);
    const a = await createMaterialUpload(db, "alice", { ...file("d1", mth), dropPosition: 0 }, NOW);
    await createMaterialUpload(db, "alice", { ...file("d2", mth), dropPosition: 0 }, NOW);
    expect(await deleteClassDrop(db, "bob", "d1", NOW)).toBeNull();
    expect(await deleteClassDrop(db, "alice", "d1", NOW)).toEqual([a?.storageKey ?? ""]);
    expect(await getClassDrop(db, "alice", "d1")).toBeNull();
    expect((await listMaterialUploads(db, "alice", { moduleId: mth })).length).toBe(1);
    expect((await db.select().from(classDrop)).map((d) => d.id)).toEqual(["d2"]);
  });
  test("grounding chunks are the ready files of this drop only, in drop then reading order", async () => {
    const { db, mth } = await setup();
    await createClassDrop(db, "alice", drop("d1", mth), NOW);
    await createClassDrop(db, "alice", drop("d2", mth), NOW);
    const a = await createMaterialUpload(db, "alice", { ...file("d1", mth), dropPosition: 0 }, NOW);
    const b = await createMaterialUpload(db, "alice", { ...file("d1", mth), dropPosition: 1, mimeType: "text/plain" }, NOW);
    const late = await createMaterialUpload(db, "alice", { ...file("d1", mth), dropPosition: 2 }, NOW);
    const other = await createMaterialUpload(db, "alice", { ...file("d2", mth), dropPosition: 0 }, NOW);
    const owner = { moduleId: mth };
    await insertMaterialChunks(db, "alice", b?.id ?? "", owner, [{ id: "cb0", position: 0, text: "pasted" }]);
    await insertMaterialChunks(db, "alice", a?.id ?? "", owner, [
      { id: "ca1", position: 1, text: "second", origin: "ai_described" },
      { id: "ca0", position: 0, text: "first" },
    ]);
    await insertMaterialChunks(db, "alice", late?.id ?? "", owner, [{ id: "cl", position: 0, text: "not ready" }]);
    await insertMaterialChunks(db, "alice", other?.id ?? "", owner, [{ id: "co", position: 0, text: "other drop" }]);
    for (const u of [a, b, other]) await updateMaterialUpload(db, "alice", u?.id ?? "", { status: "ready" }, NOW);
    const rows = await listDropGroundingChunks(db, "alice", "d1");
    expect(rows.map((r) => r.chunkId)).toEqual(["ca0", "ca1", "cb0"]);
    expect(rows.map((r) => [r.dropPosition, r.mimeType, r.origin])).toEqual([[0, "image/png", "text"], [0, "image/png", "ai_described"], [1, "text/plain", "text"]]);
    expect(await listDropGroundingChunks(db, "bob", "d1")).toEqual([]);
  });

  test("a drop's sheet is kept apart from module sheets and only its owner can store one", async () => {
    const { db, mth } = await setup();
    await createClassDrop(db, "alice", drop("d1", mth), NOW);
    const content = { title: "Week 3", sections: [], selfCheck: [], citations: [], fallback: false };
    const input = { content, groundedHash: "h", traceId: "t", buildOrder: 1 };
    expect(await upsertDropSheet(db, "bob", mth, "d1", input, NOW)).toBeNull();
    const row = await upsertDropSheet(db, "alice", mth, "d1", input, NOW);
    expect(row).toMatchObject({ kind: "class", dropId: "d1", outlineTopic: null });
    const again = await upsertDropSheet(db, "alice", mth, "d1", { ...input, groundedHash: "h2", buildOrder: 2 }, NOW);
    expect(again?.id).toBe(row?.id);
    expect((await getDropSheet(db, "alice", mth, "d1"))?.groundedHash).toBe("h2");
    expect(await getDropSheet(db, "bob", mth, "d1")).toBeNull();
  });
});
