import { describe, expect, test } from "bun:test";
import { createAssignment, getAssignment, listAssignments, updateAssignmentMode, user, module, type Db } from "./index";
import { createTestDb } from "./testing";

async function setup(): Promise<Db> {
  const db = await createTestDb();
  await db.insert(user).values({ id: "alice", name: "Alice", email: "alice@example.com" });
  await db.insert(module).values({ id: "m1", institution: "UNILAG", programme: "CS", level: 100, semester: "first", code: "CSC101", title: "Intro", topics: [], domain: "computing" });
  return db;
}

describe("assignment persistence", () => {
  test("defaults to Guided, remembers Help, and is scoped to its owner and module", async () => {
    const db = await setup();
    const created = await createAssignment(db, { userId: "alice", moduleId: "m1", title: "Week 1", questionIds: [] }, new Date("2026-01-01T00:00:00Z"));
    expect(created.mode).toBe("guided");
    expect(await updateAssignmentMode(db, "alice", created.id, "help", new Date("2026-01-02T00:00:00Z"))).toBe(true);
    expect((await getAssignment(db, "alice", created.id))?.mode).toBe("help");
    expect(await getAssignment(db, "bob", created.id)).toBeNull();
    expect((await listAssignments(db, "alice", "m1")).map((a) => a.id)).toEqual([created.id]);
  });
});
