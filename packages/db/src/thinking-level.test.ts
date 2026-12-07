import { expect, test } from "bun:test";
import { getThinkingLevel, setThinkingLevel } from "./repo/thinking-level";
import { user } from "./schema";
import { createTestDb } from "./testing";

test("thinking level defaults to auto, is stored per user, and rejects other values", async () => {
  const db = await createTestDb();
  await db.insert(user).values([
    { id: "a", name: "A", email: "a@example.com" },
    { id: "b", name: "B", email: "b@example.com" },
  ]);
  expect(await getThinkingLevel(db, "a")).toBe("auto");
  expect(await setThinkingLevel(db, "a", "high")).toBe(true);
  expect(await getThinkingLevel(db, "a")).toBe("high");
  expect(await getThinkingLevel(db, "b")).toBe("auto");
  expect(await setThinkingLevel(db, "a", "low")).toBe(true);
  expect(await getThinkingLevel(db, "a")).toBe("low");
  expect(await setThinkingLevel(db, "a", "max")).toBe(false);
  expect(await getThinkingLevel(db, "a")).toBe("low");
});
