import { describe, expect, test } from "bun:test";
import { getThinkingLevel, user, type Db } from "@tutorio/db";
import { createTestDb } from "@tutorio/db/testing";
import { setThinkingLevelFlow } from "./thinking-level-actions";

async function setup(): Promise<Db> {
  const db = await createTestDb();
  await db.insert(user).values([
    { id: "alice", name: "Alice", email: "alice@example.com" },
    { id: "bob", name: "Bob", email: "bob@example.com" },
  ]);
  return db;
}

describe("thinking level setting (A-004)", () => {
  test("stores the level for the signed-in user only", async () => {
    const db = await setup();
    expect(await setThinkingLevelFlow(db, "alice", { level: "high" })).toEqual({ ok: true, value: "high" });
    expect(await getThinkingLevel(db, "alice")).toBe("high");
    expect(await getThinkingLevel(db, "bob")).toBe("auto");
  });

  test("ignores a user id in the request and rejects anything but the three levels", async () => {
    const db = await setup();
    expect((await setThinkingLevelFlow(db, "alice", { level: "low", userId: "bob" })).ok).toBe(true);
    expect(await getThinkingLevel(db, "bob")).toBe("auto");
    for (const bad of [{}, { level: "max" }, { level: "HIGH" }, { level: 3 }, null]) {
      expect(await setThinkingLevelFlow(db, "alice", bad)).toEqual({ ok: false, message: "Please try again." });
    }
    expect(await getThinkingLevel(db, "alice")).toBe("low");
  });
});
