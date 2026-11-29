import { describe, expect, test } from "bun:test";
import { unilagCs100FirstSemester } from "@tutorio/content";
import { eq } from "drizzle-orm";
import {
  enrolInCompulsory,
  enrolInModule,
  getModule,
  listEnrolments,
  listModules,
  moduleEnrolment,
  seedModules,
  unenrolFromModule,
  user,
  type Db,
} from "./index";
import { createTestDb } from "./testing";

const FIRST = { institution: "UNILAG", level: 100, semester: "first" } as const;

async function setup(): Promise<Db> {
  const db = await createTestDb();
  await seedModules(db, unilagCs100FirstSemester);
  await db.insert(user).values([
    { id: "alice", name: "Alice", email: "alice@example.com" },
    { id: "bob", name: "Bob", email: "bob@example.com" },
  ]);
  return db;
}

async function idOf(db: Db, code: string): Promise<string> {
  const row = (await listModules(db, FIRST)).find((m) => m.code === code);
  if (row === undefined) throw new Error(`missing module ${code}`);
  return row.id;
}

describe("module seed and listing", () => {
  test("seeding is idempotent: running it twice keeps the same eight rows and ids", async () => {
    const db = await setup();
    const before = await listModules(db, FIRST);
    await seedModules(db, unilagCs100FirstSemester);
    const after = await listModules(db, FIRST);
    expect(after).toHaveLength(8);
    expect(after.map((m) => m.id)).toEqual(before.map((m) => m.id));
  });

  test("re-seeding refreshes details in place and keeps students enrolled", async () => {
    const db = await setup();
    const id = await idOf(db, "STA111");
    await enrolInModule(db, "alice", id);
    const sta = unilagCs100FirstSemester.find((m) => m.code === "STA111");
    if (sta === undefined) throw new Error("fixture");
    await seedModules(db, [{ ...sta, title: "Descriptive Statistics (revised)", units: 4 }]);
    expect(await getModule(db, id)).toMatchObject({ title: "Descriptive Statistics (revised)", units: 4 });
    expect((await listEnrolments(db, "alice")).map((e) => e.module.id)).toEqual([id]);
  });

  test("lists by institution, level and semester, ordered by code; other filters are empty", async () => {
    const db = await setup();
    const codes = (await listModules(db, FIRST)).map((m) => m.code);
    expect(codes).toEqual([...codes].sort());
    expect(await listModules(db, { ...FIRST, semester: "second" })).toEqual([]);
    expect(await listModules(db, { ...FIRST, level: 200 })).toEqual([]);
    expect(await listModules(db, { ...FIRST, institution: "OTHER" })).toEqual([]);
  });

  test("the same code at another institution is a different module", async () => {
    const db = await setup();
    const mth = unilagCs100FirstSemester.find((m) => m.code === "MTH101");
    if (mth === undefined) throw new Error("fixture");
    await seedModules(db, [{ ...mth, institution: "OTHER" }]);
    expect(await listModules(db, FIRST)).toHaveLength(8);
    expect(await listModules(db, { ...FIRST, institution: "OTHER" })).toHaveLength(1);
  });

  test("a module can be read back by id, with its topics; an unknown id is null", async () => {
    const db = await setup();
    const row = await getModule(db, await idOf(db, "LAG-CSC103"));
    expect(row).toMatchObject({ code: "LAG-CSC103", units: 3, kind: "compulsory", domain: "programming" });
    expect(row?.topics).toContain("Pointers");
    expect(await getModule(db, "nope")).toBeNull();
  });

  test("units and kind may be unknown", async () => {
    const db = await setup();
    await seedModules(db, [{ institution: "UNILAG", programme: "Computer Science", level: 100, semester: "second", code: "MTH102", title: "Calculus", units: null, kind: null, topics: ["Limits"], domain: "math" }]);
    const [row] = await listModules(db, { ...FIRST, semester: "second" });
    expect(row).toMatchObject({ units: null, kind: null });
  });
});

describe("enrolment", () => {
  test("enrolling twice is a no-op and keeps a single row", async () => {
    const db = await setup();
    const id = await idOf(db, "MTH101");
    expect(await enrolInModule(db, "alice", id)).toBe("enrolled");
    expect(await enrolInModule(db, "alice", id)).toBe("already_enrolled");
    expect(await db.select().from(moduleEnrolment)).toHaveLength(1);
  });

  test("enrolling in an unknown module reports not_found and stores nothing", async () => {
    const db = await setup();
    expect(await enrolInModule(db, "alice", "nope")).toBe("not_found");
    expect(await db.select().from(moduleEnrolment)).toHaveLength(0);
  });

  test("unenrol removes the enrolment; doing it again reports nothing removed", async () => {
    const db = await setup();
    const id = await idOf(db, "MTH101");
    await enrolInModule(db, "alice", id);
    expect(await unenrolFromModule(db, "alice", id)).toBe(true);
    expect(await listEnrolments(db, "alice")).toEqual([]);
    expect(await unenrolFromModule(db, "alice", id)).toBe(false);
    // The module itself is untouched.
    expect(await getModule(db, id)).not.toBeNull();
  });

  test("enrolments are scoped to the student: reads, unenrol and enrol-all never cross users", async () => {
    const db = await setup();
    const mth = await idOf(db, "MTH101");
    const phy = await idOf(db, "PHY101");
    await enrolInModule(db, "alice", mth);
    await enrolInModule(db, "bob", phy);
    expect((await listEnrolments(db, "alice")).map((e) => e.module.code)).toEqual(["MTH101"]);
    expect((await listEnrolments(db, "bob")).map((e) => e.module.code)).toEqual(["PHY101"]);
    // Bob cannot remove Alice's enrolment.
    expect(await unenrolFromModule(db, "bob", mth)).toBe(false);
    expect((await listEnrolments(db, "alice")).map((e) => e.module.code)).toEqual(["MTH101"]);
    // Enrolling Bob in everything leaves Alice's list alone.
    await enrolInCompulsory(db, "bob", FIRST);
    expect((await listEnrolments(db, "alice")).map((e) => e.module.code)).toEqual(["MTH101"]);
  });

  test("enrol-all-compulsory adds the seven compulsory modules, skips the elective and counts only new ones", async () => {
    const db = await setup();
    await enrolInModule(db, "alice", await idOf(db, "GST111"));
    expect(await enrolInCompulsory(db, "alice", FIRST)).toBe(6);
    const mine = await listEnrolments(db, "alice");
    expect(mine).toHaveLength(7);
    expect(mine.every((e) => e.module.kind === "compulsory")).toBe(true);
    expect(mine.map((e) => e.module.code)).not.toContain("LAG-CYB105");
    expect(await enrolInCompulsory(db, "alice", FIRST)).toBe(0);
    expect(await listEnrolments(db, "alice")).toHaveLength(7);
  });

  test("enrol-all keeps an elective the student already chose", async () => {
    const db = await setup();
    await enrolInModule(db, "alice", await idOf(db, "LAG-CYB105"));
    await enrolInCompulsory(db, "alice", FIRST);
    const mine = await listEnrolments(db, "alice");
    expect(mine).toHaveLength(8);
    expect(mine.reduce((n, e) => n + (e.module.units ?? 0), 0)).toBe(18);
  });

  test("enrol-all for a semester with no modules adds nothing", async () => {
    const db = await setup();
    expect(await enrolInCompulsory(db, "alice", { ...FIRST, semester: "second" })).toBe(0);
  });

  test("deleting a student removes their enrolments but not the modules", async () => {
    const db = await setup();
    await enrolInCompulsory(db, "alice", FIRST);
    await db.delete(user).where(eq(user.id, "alice"));
    expect(await db.select().from(moduleEnrolment)).toHaveLength(0);
    expect(await listModules(db, FIRST)).toHaveLength(8);
  });
});
