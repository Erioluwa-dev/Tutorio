import { describe, expect, test } from "bun:test";
import { unilagCs100FirstSemester } from "@tutorio/content";
import { MATERIAL_KINDS } from "@tutorio/core";
import { eq, sql } from "drizzle-orm";
import {
  countModuleUploads,
  course,
  createMaterialUpload,
  curriculum,
  deleteMaterialUpload,
  deleteMaterialUploads,
  enrolInModule,
  insertMaterialChunks,
  isEnrolledInModule,
  listMaterialStorageKeys,
  listMaterialUploads,
  listModules,
  materialChunk,
  materialKindEnum,
  materialUpload,
  materialUploadLog,
  reserveMaterialUpload,
  searchMaterialChunks,
  seedModules,
  unenrolFromModule,
  user,
  type Db,
  type MaterialKindValue,
} from "./index";
import { createTestDb } from "./testing";

const NOW = new Date("2026-11-07T12:00:00Z");
const FIRST = { institution: "UNILAG", level: 100, semester: "first" } as const;

interface Ctx {
  db: Db;
  mth: string;
  phy: string;
}

async function setup(): Promise<Ctx> {
  const db = await createTestDb();
  await seedModules(db, unilagCs100FirstSemester);
  await db.insert(user).values([
    { id: "alice", name: "Alice", email: "alice@example.com" },
    { id: "bob", name: "Bob", email: "bob@example.com" },
  ]);
  await db.insert(curriculum).values({ id: "cur", slug: "cur", title: "Cur", version: "1", status: "generated", createdBy: "alice" });
  await db.insert(course).values({ id: "course-alice", userId: "alice", curriculumId: "cur" });
  const modules = await listModules(db, FIRST);
  const idOf = (code: string): string => modules.find((m) => m.code === code)?.id ?? "";
  return { db, mth: idOf("MTH101"), phy: idOf("PHY101") };
}

/** Drizzle queries are thenables, not promises, so `expect().rejects` cannot take them directly. */
async function refused(run: () => PromiseLike<unknown>): Promise<void> {
  let failed = false;
  try {
    await run();
  } catch {
    failed = true;
  }
  expect(failed).toBe(true);
}

let n = 0;
const base = (kind: MaterialKindValue = "notes") => ({
  id: `u${String((n += 1))}`,
  kind,
  fileName: "f.pdf",
  mimeType: "application/pdf",
  sizeBytes: 10,
  storageKey: `k${String(n)}`,
});

describe("material kinds", () => {
  test("the database enum matches the core list", () => {
    expect([...materialKindEnum.enumValues]).toEqual([...MATERIAL_KINDS]);
  });
});

describe("one owner: course or module", () => {
  test("the database refuses an upload or chunk with both owners or neither", async () => {
    const { db, mth } = await setup();
    const row = { ...base(), userId: "alice", status: "ready" as const };
    await refused(() => db.insert(materialUpload).values({ ...row, courseId: "course-alice", moduleId: mth }));
    await refused(() => db.insert(materialUpload).values({ ...row, id: "none" }));
    await db.insert(materialUpload).values({ ...row, id: "ok", courseId: "course-alice" });
    const chunk = { uploadId: "ok", userId: "alice", position: 0, text: "x" };
    await refused(() => db.insert(materialChunk).values({ ...chunk, id: "c1", courseId: "course-alice", moduleId: mth }));
    await refused(() => db.insert(materialChunk).values({ ...chunk, id: "c2" }));
  });

  test("kind defaults to notes and unknown kinds are refused", async () => {
    const { db } = await setup();
    const [row] = await db
      .insert(materialUpload)
      .values({ id: "d", userId: "alice", courseId: "course-alice", fileName: "f", mimeType: "application/pdf", sizeBytes: 1, storageKey: "k" })
      .returning();
    expect(row?.kind).toBe("notes");
    await refused(() => db.execute(sql`update material_upload set kind = 'bogus' where id = 'd'`));
  });
});

describe("enrolment gating", () => {
  test("a student can upload to a module only while enrolled in it", async () => {
    const { db, mth, phy } = await setup();
    expect(await createMaterialUpload(db, "alice", { ...base("past_paper"), moduleId: mth }, NOW)).toBeNull();
    await enrolInModule(db, "alice", mth);
    expect(await isEnrolledInModule(db, "alice", mth)).toBe(true);
    const row = await createMaterialUpload(db, "alice", { ...base("past_paper"), moduleId: mth }, NOW);
    expect(row).toMatchObject({ moduleId: mth, courseId: null, kind: "past_paper", userId: "alice" });
    // Not enrolled in another module, and another student's enrolment does not count.
    expect(await createMaterialUpload(db, "alice", { ...base(), moduleId: phy }, NOW)).toBeNull();
    await enrolInModule(db, "bob", phy);
    expect(await createMaterialUpload(db, "alice", { ...base(), moduleId: phy }, NOW)).toBeNull();
    expect(await createMaterialUpload(db, "alice", { ...base(), moduleId: "missing" }, NOW)).toBeNull();
    expect(await db.select().from(materialUpload)).toHaveLength(1);
  });

  test("a course upload still needs the student's own course", async () => {
    const { db } = await setup();
    expect(await createMaterialUpload(db, "bob", { ...base(), courseId: "course-alice" }, NOW)).toBeNull();
    expect(await createMaterialUpload(db, "alice", { ...base("syllabus"), courseId: "course-alice" }, NOW)).toMatchObject({ kind: "syllabus", moduleId: null });
  });
});

describe("module-scoped listing, search and delete", () => {
  test("listings are per owner and per student", async () => {
    const { db, mth, phy } = await setup();
    for (const m of [mth, phy]) for (const u of ["alice", "bob"]) await enrolInModule(db, u, m);
    const a1 = await createMaterialUpload(db, "alice", { ...base("past_paper"), moduleId: mth }, new Date(NOW.getTime() + 1));
    const a2 = await createMaterialUpload(db, "alice", { ...base("notes"), moduleId: mth }, new Date(NOW.getTime() + 2));
    await createMaterialUpload(db, "alice", { ...base("notes"), moduleId: phy }, NOW);
    await createMaterialUpload(db, "bob", { ...base("notes"), moduleId: mth }, NOW);
    await createMaterialUpload(db, "alice", { ...base("notes"), courseId: "course-alice" }, NOW);
    const listed = await listMaterialUploads(db, "alice", { moduleId: mth });
    expect(listed.map((r) => r.id)).toEqual([a2?.id ?? "", a1?.id ?? ""]);
    expect(await listMaterialUploads(db, "alice", { courseId: "course-alice" })).toHaveLength(1);
    expect(await listMaterialUploads(db, "bob", { moduleId: phy })).toHaveLength(0);
  });

  test("search is scoped to the module, the student and optionally the kind; chunks stay unmapped", async () => {
    const { db, mth, phy } = await setup();
    for (const m of [mth, phy]) await enrolInModule(db, "alice", m);
    const paper = await createMaterialUpload(db, "alice", { ...base("past_paper"), moduleId: mth }, NOW);
    const notes = await createMaterialUpload(db, "alice", { ...base("notes"), moduleId: mth }, NOW);
    const other = await createMaterialUpload(db, "alice", { ...base("notes"), moduleId: phy }, NOW);
    for (const [u, owner, text] of [
      [paper, { moduleId: mth }, "Solve the quadratic equation by completing the square."],
      [notes, { moduleId: mth }, "A quadratic equation has at most two real roots."],
      [other, { moduleId: phy }, "A quadratic drag term appears in fluid motion."],
    ] as const) {
      if (u === null) throw new Error("setup");
      await insertMaterialChunks(db, "alice", u.id, owner, [{ id: `c-${u.id}`, position: 0, text }]);
      await db.update(materialUpload).set({ status: "ready" }).where(eq(materialUpload.id, u.id));
    }
    const all = await searchMaterialChunks(db, { userId: "alice", moduleId: mth, query: "quadratic", limit: 10 });
    expect(all.map((h) => h.uploadId).sort()).toEqual([paper?.id ?? "", notes?.id ?? ""].sort());
    const papers = await searchMaterialChunks(db, { userId: "alice", moduleId: mth, query: "quadratic", kind: "past_paper", limit: 10 });
    expect(papers.map((h) => h.uploadId)).toEqual([paper?.id ?? ""]);
    expect(await searchMaterialChunks(db, { userId: "bob", moduleId: mth, query: "quadratic", limit: 10 })).toEqual([]);
    expect(await searchMaterialChunks(db, { userId: "alice", courseId: "course-alice", query: "quadratic", limit: 10 })).toEqual([]);
    const chunks = await db.select().from(materialChunk);
    expect(chunks.every((c) => c.courseId === null && c.moduleId !== null)).toBe(true);
  });

  test("delete removes the upload and its chunks, only for the owner, and keeps the quota spent", async () => {
    const { db, mth } = await setup();
    await enrolInModule(db, "alice", mth);
    const limits = { maxFilesPerDay: 1, maxBytesPerDay: 1000 };
    expect(await reserveMaterialUpload(db, "alice", 10, limits, NOW)).toBe(true);
    const up = await createMaterialUpload(db, "alice", { ...base(), moduleId: mth }, NOW);
    if (up === null) throw new Error("setup");
    await insertMaterialChunks(db, "alice", up.id, { moduleId: mth }, [{ id: "ch", position: 0, text: "hello" }]);
    expect(await deleteMaterialUpload(db, "bob", up.id)).toBeNull();
    expect(await deleteMaterialUpload(db, "alice", up.id)).toBe(up.storageKey);
    expect(await db.select().from(materialChunk)).toHaveLength(0);
    expect(await db.select().from(materialUploadLog)).toHaveLength(1);
    expect(await reserveMaterialUpload(db, "alice", 10, limits, NOW)).toBe(false);
  });

  test("the quota is one pool for every owner", async () => {
    const { db } = await setup();
    const limits = { maxFilesPerDay: 2, maxBytesPerDay: 1000 };
    expect(await reserveMaterialUpload(db, "alice", 10, limits, NOW)).toBe(true);
    expect(await reserveMaterialUpload(db, "alice", 10, limits, NOW)).toBe(true);
    expect(await reserveMaterialUpload(db, "alice", 10, limits, NOW)).toBe(false);
  });

  test("bulk listing and deletion can target one module, leaving other owners alone", async () => {
    const { db, mth, phy } = await setup();
    for (const m of [mth, phy]) await enrolInModule(db, "alice", m);
    await createMaterialUpload(db, "alice", { ...base(), moduleId: mth }, NOW);
    await createMaterialUpload(db, "alice", { ...base(), moduleId: phy }, NOW);
    await createMaterialUpload(db, "alice", { ...base(), courseId: "course-alice" }, NOW);
    expect(await listMaterialStorageKeys(db, "alice")).toHaveLength(3);
    expect(await listMaterialStorageKeys(db, "alice", { moduleId: mth })).toHaveLength(1);
    expect(await deleteMaterialUploads(db, "alice", { moduleId: mth })).toHaveLength(1);
    expect(await listMaterialStorageKeys(db, "alice")).toHaveLength(2);
  });

  test("unenrolling keeps the uploads but blocks new ones", async () => {
    const { db, mth } = await setup();
    await enrolInModule(db, "alice", mth);
    await createMaterialUpload(db, "alice", { ...base(), moduleId: mth }, NOW);
    await unenrolFromModule(db, "alice", mth);
    expect(await createMaterialUpload(db, "alice", { ...base(), moduleId: mth }, NOW)).toBeNull();
    expect(await listMaterialUploads(db, "alice", { moduleId: mth })).toHaveLength(1);
  });

  test("file counts per module are the student's own", async () => {
    const { db, mth, phy } = await setup();
    for (const u of ["alice", "bob"]) await enrolInModule(db, u, mth);
    await enrolInModule(db, "alice", phy);
    await createMaterialUpload(db, "alice", { ...base(), moduleId: mth }, NOW);
    await createMaterialUpload(db, "alice", { ...base(), moduleId: mth }, NOW);
    await createMaterialUpload(db, "alice", { ...base(), moduleId: phy }, NOW);
    await createMaterialUpload(db, "alice", { ...base(), courseId: "course-alice" }, NOW);
    await createMaterialUpload(db, "bob", { ...base(), moduleId: mth }, NOW);
    expect(Object.fromEntries(await countModuleUploads(db, "alice"))).toEqual({ [mth]: 2, [phy]: 1 });
    expect(Object.fromEntries(await countModuleUploads(db, "bob"))).toEqual({ [mth]: 1 });
  });
});
