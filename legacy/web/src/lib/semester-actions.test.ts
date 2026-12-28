import { describe, expect, test } from "bun:test";
import { unilagCs100FirstSemester } from "@tutorio/content";
import { listEnrolments, listModules, seedModules, user, type Db } from "@tutorio/db";
import { createTestDb } from "@tutorio/db/testing";
import { enrolAllCompulsoryFlow, enrolFlow, semesterFilter, summariseSemester, unenrolFlow, unitsLabel } from "./semester-actions";

async function setup(): Promise<{ db: Db; ids: Record<string, string> }> {
  const db = await createTestDb();
  await seedModules(db, unilagCs100FirstSemester);
  await db.insert(user).values([
    { id: "alice", name: "Alice", email: "alice@example.com" },
    { id: "bob", name: "Bob", email: "bob@example.com" },
  ]);
  const ids = Object.fromEntries((await listModules(db, semesterFilter)).map((m) => [m.code, m.id]));
  return { db, ids };
}

describe("enrol, unenrol and enrol-all flows", () => {
  test("act on the session's user id; a user id smuggled into the form is ignored", async () => {
    const { db, ids } = await setup();
    const r = await enrolFlow(db, "alice", { moduleId: ids["MTH101"], userId: "bob" });
    expect(r.ok).toBe(true);
    expect((await listEnrolments(db, "alice")).map((e) => e.module.code)).toEqual(["MTH101"]);
    expect(await listEnrolments(db, "bob")).toEqual([]);
  });

  test("enrolling twice succeeds and leaves one enrolment", async () => {
    const { db, ids } = await setup();
    expect((await enrolFlow(db, "alice", { moduleId: ids["MTH101"] })).ok).toBe(true);
    expect((await enrolFlow(db, "alice", { moduleId: ids["MTH101"] })).ok).toBe(true);
    expect(await listEnrolments(db, "alice")).toHaveLength(1);
  });

  test("a missing id is rejected, and an unknown course gets a plain message with no internals", async () => {
    const { db } = await setup();
    expect(await enrolFlow(db, "alice", {})).toEqual({ ok: false, message: "Please try again." });
    expect(await unenrolFlow(db, "alice", { moduleId: "   " })).toEqual({ ok: false, message: "Please try again." });
    const unknown = await enrolFlow(db, "alice", { moduleId: "does-not-exist" });
    expect(unknown).toEqual({ ok: false, message: "We could not find that course. It may have been removed." });
    expect(await listEnrolments(db, "alice")).toEqual([]);
  });

  test("unenrol removes only the session user's enrolment", async () => {
    const { db, ids } = await setup();
    await enrolFlow(db, "alice", { moduleId: ids["PHY101"] });
    await enrolFlow(db, "bob", { moduleId: ids["PHY101"] });
    expect((await unenrolFlow(db, "alice", { moduleId: ids["PHY101"] })).ok).toBe(true);
    expect(await listEnrolments(db, "alice")).toEqual([]);
    expect(await listEnrolments(db, "bob")).toHaveLength(1);
    // Unenrolling when not enrolled is fine too.
    expect((await unenrolFlow(db, "alice", { moduleId: ids["PHY101"] })).ok).toBe(true);
  });

  test("enrol-all adds the compulsory courses for this semester and reports how many were new", async () => {
    const { db, ids } = await setup();
    await enrolFlow(db, "alice", { moduleId: ids["GST111"] });
    expect(await enrolAllCompulsoryFlow(db, "alice")).toEqual({ ok: true, value: 6 });
    expect(await enrolAllCompulsoryFlow(db, "alice")).toEqual({ ok: true, value: 0 });
    const summary = summariseSemester(await listModules(db, semesterFilter), new Set((await listEnrolments(db, "alice")).map((e) => e.module.id)));
    expect(summary).toEqual({ enrolledCount: 7, totalCount: 8, enrolledUnits: 16, missingCompulsory: 0 });
  });
});

describe("semester summary", () => {
  const modules = unilagCs100FirstSemester.map((m, i) => ({ ...m, id: `m${String(i)}`, createdAt: new Date(0), ownerUserId: null }));

  test("totals units over the enrolled courses only", () => {
    expect(summariseSemester(modules, new Set()).enrolledUnits).toBe(0);
    expect(summariseSemester(modules, new Set(modules.map((m) => m.id)))).toEqual({ enrolledCount: 8, totalCount: 8, enrolledUnits: 18, missingCompulsory: 0 });
    expect(summariseSemester(modules, new Set(["m0", "m4"]))).toMatchObject({ enrolledCount: 2, enrolledUnits: 5, missingCompulsory: 5 });
  });

  test("ignores enrolments that are not in the listed semester and treats unknown units as zero", () => {
    const withUnknown = modules.map((m, i) => (i === 0 ? { ...m, units: null } : m));
    expect(summariseSemester(withUnknown, new Set(["m0", "elsewhere"]))).toMatchObject({ enrolledCount: 1, enrolledUnits: 0 });
  });

  test("units read in plain English", () => {
    expect(unitsLabel(1)).toBe("1 unit");
    expect(unitsLabel(3)).toBe("3 units");
    expect(unitsLabel(null)).toBe("Units to be confirmed");
  });
});
