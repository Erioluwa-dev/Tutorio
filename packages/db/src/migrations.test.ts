import { expect, test } from "bun:test";
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { eq, sql } from "drizzle-orm";
import { courseGenerationAttempt, curriculum, insertAgentRun, materialChunk, materialUpload, reserveWorkingPhoto, user, workingPhotoAttempt } from "./index";
import { createTestDb, migrateTestDb } from "./testing";

test("material_kind migration backfills existing T-005 uploads as notes and keeps them valid", async () => {
  const source = join(import.meta.dirname, "../drizzle");
  const folder = await mkdtemp(join(tmpdir(), "tutorio-migrations-kind-"));
  const journal = JSON.parse(await readFile(join(source, "meta/_journal.json"), "utf8")) as { entries: { idx: number; tag: string }[] };
  const before = journal.entries.findIndex((e) => e.tag.endsWith("_material_kind")) - 1;
  try {
    await mkdir(join(folder, "meta"));
    for (const entry of journal.entries) await copyFile(join(source, `${entry.tag}.sql`), join(folder, `${entry.tag}.sql`));
    const through = async (idx: number) => {
      await writeFile(join(folder, "meta/_journal.json"), JSON.stringify({ ...journal, entries: journal.entries.filter((e) => e.idx <= idx) }));
    };
    expect(before).toBeGreaterThan(0);
    await through(before);
    const db = await createTestDb(folder);
    // The T-005 shape: a course owner, no kind, no module column yet.
    await db.execute(sql`insert into "user" (id, name, email) values ('alice', 'Alice', 'alice@example.com')`);
    await db.execute(sql`insert into curriculum (id, slug, title, version, status, created_by) values ('cur', 'cur', 'Cur', '1', 'generated', 'alice')`);
    await db.execute(sql`insert into course (id, user_id, curriculum_id) values ('c1', 'alice', 'cur')`);
    for (const [id, status] of [["m1", "ready"], ["m2", "failed"], ["m3", "processing"]] as const) {
      await db.execute(
        sql`insert into material_upload (id, user_id, course_id, file_name, mime_type, size_bytes, storage_key, status) values (${id}, 'alice', 'c1', 'notes.pdf', 'application/pdf', 10, ${`k-${id}`}, ${status}::material_status)`,
      );
    }
    await db.execute(sql`insert into material_chunk (id, upload_id, user_id, course_id, position, text) values ('ch1', 'm1', 'alice', 'c1', 0, 'recursion needs a base case')`);

    await through(before + 1);
    await migrateTestDb(db, folder);

    const uploads = await db.select({ id: materialUpload.id, kind: materialUpload.kind, courseId: materialUpload.courseId, moduleId: materialUpload.moduleId }).from(materialUpload).orderBy(materialUpload.id);
    expect(uploads).toEqual([
      { id: "m1", kind: "notes", courseId: "c1", moduleId: null },
      { id: "m2", kind: "notes", courseId: "c1", moduleId: null },
      { id: "m3", kind: "notes", courseId: "c1", moduleId: null },
    ]);
    const chunks = await db.select({ courseId: materialChunk.courseId, moduleId: materialChunk.moduleId }).from(materialChunk);
    expect(chunks).toEqual([{ courseId: "c1", moduleId: null }]);
    // The new constraints are live on the migrated database, and search still finds the old chunk.
    let refused = false;
    try {
      await db.update(materialUpload).set({ courseId: null }).where(eq(materialUpload.id, "m1"));
    } catch {
      refused = true;
    }
    expect(refused).toBe(true);
    const found = await db.select({ id: materialChunk.id }).from(materialChunk).where(sql`${materialChunk.search} @@ websearch_to_tsquery('english', 'base case')`);
    expect(found).toHaveLength(1);
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
}, 60000);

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
    // Raw SQL: the table is at an older migration here, so the current schema's columns do not all exist yet.
    await db.execute(sql`insert into curriculum (id, slug, title, version, status, created_by) values ('legacy', 'legacy', 'Legacy', '1', 'generated', 'alice')`);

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
