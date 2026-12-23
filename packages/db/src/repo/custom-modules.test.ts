import { expect, test } from "bun:test";
import { enrolInModule, getModuleForUser, insertCustomModule, listEnrolments, listModules, seedModules, deleteCustomModuleRow, getOwnedCustomModule } from "./modules";
import { user } from "../schema";
import { createTestDb } from "../testing";

const input = { institution: "UNILAG", code: "MTH101", title: "Mine", level: 100, semester: "first" as const, units: null, domain: "programming" };

test("a custom module is private, unique per owner, capped per day and deletable by its owner only", async () => {
  const db = await createTestDb();
  for (const id of ["alice", "bob"]) await db.insert(user).values({ id, name: id, email: `${id}@example.com` });
  const now = new Date("2026-03-01T12:00:00Z");
  await seedModules(db, [{ institution: "UNILAG", programme: "CS", level: 100, semester: "first", code: "MTH101", title: "Maths", topics: ["a"], domain: "math" }]);

  const a = await insertCustomModule(db, "alice", input, 2, now);
  if (!a.ok) throw new Error("expected created");
  // The same code is fine for another student and for the catalogue, but not twice for one student.
  expect((await insertCustomModule(db, "bob", input, 2, now)).ok).toBe(true);
  expect(await insertCustomModule(db, "alice", input, 2, now)).toEqual({ ok: false, code: "duplicate" });
  expect((await insertCustomModule(db, "alice", { ...input, code: "X2" }, 2, now)).ok).toBe(true);
  expect(await insertCustomModule(db, "alice", { ...input, code: "X3" }, 2, now)).toEqual({ ok: false, code: "daily_cap" });

  expect((await listModules(db, { institution: "UNILAG", level: 100, semester: "first" })).map((m) => m.title)).toEqual(["Maths"]);
  expect(await getModuleForUser(db, "bob", a.module.id)).toBeNull();
  expect(await enrolInModule(db, "bob", a.module.id)).toBe("not_found");
  expect((await listEnrolments(db, "alice")).length).toBe(2);
  expect(await deleteCustomModuleRow(db, "bob", a.module.id)).toBe(false);
  expect(await deleteCustomModuleRow(db, "alice", a.module.id)).toBe(true);
  expect(await getOwnedCustomModule(db, "alice", a.module.id)).toBeNull();
});
