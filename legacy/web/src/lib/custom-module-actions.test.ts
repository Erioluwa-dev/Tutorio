import { describe, expect, test } from "bun:test";
import { getModuleForUser, listEnrolments, listOwnedCustomModules, user, type Db } from "@tutorio/db";
import { createTestDb } from "@tutorio/db/testing";
import { createCustomModuleService, MAX_CUSTOM_MODULES_PER_DAY } from "@tutorio/learning";
import { createCustomModuleFlow, deleteCustomModuleFlow } from "./custom-module-actions";

const NOW = new Date("2026-03-01T12:00:00Z");
const FORM = { institution: "Uni", code: "CSC999", title: "My course", level: "200", semester: "second", units: "3" };

async function setup() {
  const db: Db = await createTestDb();
  for (const id of ["alice", "bob"]) await db.insert(user).values({ id, name: id, email: `${id}@example.com` });
  const materials: Parameters<typeof createCustomModuleService>[0]["materials"] = {
    deleteDrop: () => Promise.resolve({ ok: true, value: null }),
    deleteAllModuleMaterials: () => Promise.resolve(0),
  };
  // The real service on a real test database: only file storage is stubbed, since no module here has files.
  const service = createCustomModuleService({ db, materials, now: () => NOW, enabledDomains: ["programming"] });
  return { db, service };
}

describe("create flow", () => {
  test("creates the course for the session user, enrols them, and returns its id for the redirect", async () => {
    const { db, service } = await setup();
    const out = await createCustomModuleFlow(service, "alice", { ...FORM, userId: "bob" });
    if (!out.ok) throw new Error(out.message);
    expect((await getModuleForUser(db, "alice", out.value.moduleId))?.title).toBe("My course");
    expect((await listEnrolments(db, "alice")).map((e) => e.module.id)).toEqual([out.value.moduleId]);
    expect(await listOwnedCustomModules(db, "bob")).toEqual([]);
  });

  test("an empty units box means unknown; a bad one is named", async () => {
    const { db, service } = await setup();
    expect((await createCustomModuleFlow(service, "alice", { ...FORM, units: "" })).ok).toBe(true);
    expect((await listOwnedCustomModules(db, "alice"))[0]?.units).toBeNull();
    const bad = await createCustomModuleFlow(service, "alice", { ...FORM, code: "OTHER", units: "abc" });
    expect(bad).toEqual({ ok: false, message: "Units must be a whole number from 0 to 30, or left empty." });
  });

  test("each missing field gets its own friendly message", async () => {
    const { service } = await setup();
    const bad = await createCustomModuleFlow(service, "alice", { ...FORM, title: undefined });
    expect(bad).toEqual({ ok: false, message: "Please enter the course title, up to 120 characters." });
    const level = await createCustomModuleFlow(service, "alice", { ...FORM, level: "150" });
    expect(level).toEqual({ ok: false, message: "Please choose a level from 100 to 600." });
  });

  test("a duplicate code and the daily cap are explained", async () => {
    const { service } = await setup();
    await createCustomModuleFlow(service, "alice", FORM);
    expect(await createCustomModuleFlow(service, "alice", FORM)).toEqual({ ok: false, message: "You already have a course with that code at that school." });
    for (let i = 1; i < MAX_CUSTOM_MODULES_PER_DAY; i += 1) await createCustomModuleFlow(service, "alice", { ...FORM, code: `X${String(i)}` });
    const capped = await createCustomModuleFlow(service, "alice", { ...FORM, code: "LAST" });
    expect(capped).toEqual({ ok: false, message: "You have added 3 courses today. You can add another tomorrow." });
  });
});

describe("delete flow and owner-aware read", () => {
  test("the owner deletes; a stranger cannot, and cannot read it either", async () => {
    const { db, service } = await setup();
    const made = await createCustomModuleFlow(service, "alice", FORM);
    if (!made.ok) throw new Error(made.message);
    const id = made.value.moduleId;
    expect(await getModuleForUser(db, "bob", id)).toBeNull();
    expect(await deleteCustomModuleFlow(service, "bob", id)).toEqual({ ok: false, message: "We could not find that course. It may have been removed." });
    expect(await getModuleForUser(db, "alice", id)).not.toBeNull();
    expect(await deleteCustomModuleFlow(service, "alice", id)).toEqual({ ok: true, value: null });
    expect(await getModuleForUser(db, "alice", id)).toBeNull();
  });

  test("a missing id is rejected before the service runs", async () => {
    const { service } = await setup();
    expect((await deleteCustomModuleFlow(service, "alice", undefined)).ok).toBe(false);
  });
});
