import { describe, expect, test } from "bun:test";
import { readFile } from "node:fs/promises";
import { sql } from "drizzle-orm";
import { courseGenerationAttempt, curriculum, reserveCourseGeneration, user } from "./index";
import { createTestDb } from "./testing";

const NOW = new Date("2026-01-02T00:00:00Z");
const SINCE = new Date("2026-01-01T00:00:00Z");

async function setup() {
  const db = await createTestDb();
  for (const id of ["alice", "bob"]) await db.insert(user).values({ id, name: id, email: `${id}@example.com` });
  return db;
}

describe("course generation reservations", () => {
  test("the upgrade preserves legacy generated-course usage and is safe to backfill twice", async () => {
    const db = await setup();
    await db.insert(curriculum).values([
      { id: "legacy-generated", slug: "legacy-generated", title: "Generated", version: "1", status: "generated", createdBy: "alice", createdAt: NOW },
      { id: "authored", slug: "authored", title: "Authored", version: "1", status: "draft", createdAt: NOW },
    ]);
    const migration = await readFile(new URL("../drizzle/0008_tricky_pete_wisdom.sql", import.meta.url), "utf8");
    const backfill = migration.split("--> statement-breakpoint").at(-1);
    if (backfill === undefined) throw new Error("missing backfill statement");
    await db.execute(sql.raw(backfill));
    await db.execute(sql.raw(backfill));
    expect(await db.select().from(courseGenerationAttempt)).toHaveLength(1);
    expect(await reserveCourseGeneration(db, "alice", SINCE, 1, NOW)).toBe(false);
    expect(await reserveCourseGeneration(db, "bob", SINCE, 1, NOW)).toBe(true);
  });

  test("quota is user scoped and reservations expire exactly after 24 hours", async () => {
    const db = await setup();
    await db.insert(courseGenerationAttempt).values({ id: "expired", userId: "alice", createdAt: SINCE });
    expect(await reserveCourseGeneration(db, "alice", SINCE, 1, NOW)).toBe(true);
    expect(await reserveCourseGeneration(db, "alice", SINCE, 1, NOW)).toBe(false);
    expect(await reserveCourseGeneration(db, "bob", SINCE, 1, NOW)).toBe(true);
    const tomorrow = new Date("2026-01-03T00:00:00Z");
    expect(await reserveCourseGeneration(db, "alice", NOW, 1, tomorrow)).toBe(true);
  });

  test("concurrent reservations cannot exceed the remaining quota", async () => {
    const db = await setup();
    const results = await Promise.all(Array.from({ length: 6 }, () => reserveCourseGeneration(db, "alice", SINCE, 2, NOW)));
    expect(results.filter(Boolean)).toHaveLength(2);
    expect(await db.select().from(courseGenerationAttempt)).toHaveLength(2);
  });

  test("an unknown user or zero allowance cannot reserve model work", async () => {
    const db = await setup();
    expect(await reserveCourseGeneration(db, "missing", SINCE, 1, NOW)).toBe(false);
    expect(await reserveCourseGeneration(db, "alice", SINCE, 0, NOW)).toBe(false);
    expect(await db.select().from(courseGenerationAttempt)).toHaveLength(0);
  });

  test("a reservation key makes re-reserving for the same job a no-op, and different keys use separate attempts", async () => {
    const db = await setup();
    expect(await reserveCourseGeneration(db, "alice", SINCE, 2, NOW, "job-1")).toBe(true);
    // The same job resuming after a pause must not use a second attempt, even when the allowance is nearly spent.
    expect(await reserveCourseGeneration(db, "alice", SINCE, 2, NOW, "job-1")).toBe(true);
    expect(await db.select().from(courseGenerationAttempt)).toHaveLength(1);
    expect(await reserveCourseGeneration(db, "alice", SINCE, 2, NOW, "job-2")).toBe(true);
    expect(await reserveCourseGeneration(db, "alice", SINCE, 2, NOW, "job-3")).toBe(false);
    expect(await db.select().from(courseGenerationAttempt)).toHaveLength(2);
  });

  test("a key is scoped to its user, so another user's reservation is never reused or in the way", async () => {
    const db = await setup();
    expect(await reserveCourseGeneration(db, "alice", SINCE, 1, NOW, "job-1")).toBe(true);
    expect(await reserveCourseGeneration(db, "bob", SINCE, 1, NOW, "job-1")).toBe(true);
    expect(await db.select().from(courseGenerationAttempt)).toHaveLength(2);
  });
});
