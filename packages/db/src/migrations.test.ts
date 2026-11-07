import { expect, test } from "bun:test";
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { sql } from "drizzle-orm";
import { courseGenerationAttempt, curriculum, insertAgentRun, reserveWorkingPhoto, user, workingPhotoAttempt } from "./index";
import { createTestDb, migrateTestDb } from "./testing";

test("upgrade from main through PR #2 preserves quota usage and applies every combined migration", async () => {
  const source = join(import.meta.dirname, "../drizzle");
  const folder = await mkdtemp(join(tmpdir(), "tutorio-migrations-"));
  const journal = JSON.parse(await readFile(join(source, "meta/_journal.json"), "utf8")) as { entries: { idx: number; tag: string }[] };
  const through = async (idx: number) => {
    await writeFile(join(folder, "meta/_journal.json"), JSON.stringify({ ...journal, entries: journal.entries.filter((e) => e.idx <= idx) }));
  };
  try {
    await mkdir(join(folder, "meta"));
    for (const entry of journal.entries) await copyFile(join(source, `${entry.tag}.sql`), join(folder, `${entry.tag}.sql`));
    await through(7);
    const db = await createTestDb(folder);
    await db.insert(user).values({ id: "alice", name: "Alice", email: "alice@example.com" });
    await db.insert(curriculum).values({ id: "legacy", slug: "legacy", title: "Legacy", version: "1", status: "generated", createdBy: "alice" });

    // This is the exact migration published in PR #2, so databases already on it can continue upgrading.
    await through(8);
    await migrateTestDb(db, folder);
    expect(await db.select().from(courseGenerationAttempt)).toHaveLength(1);
    for (const provider of ["primary", "failover"]) {
      await insertAgentRun(db, { userId: "alice", sessionId: null, traceId: "legacy-photo", role: "working.transcribe", tier: "fast", provider, model: "test", status: "failed", latencyMs: 1 });
    }

    await through(journal.entries.length - 1);
    await migrateTestDb(db, folder);
    await migrateTestDb(db, folder); // Already-applied migrations must remain a no-op.
    expect(await db.select().from(courseGenerationAttempt)).toHaveLength(1);
    expect(await db.select().from(workingPhotoAttempt)).toHaveLength(1);
    expect(await reserveWorkingPhoto(db, "alice", 1, new Date())).toBe(false);
    await db.execute(sql`select 'code'::answer_type`);
    await db.execute(sql`select working from attempt limit 0`);
    await db.execute(sql`select search from material_chunk limit 0`);
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
}, 60000);
