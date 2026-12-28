import { describe, expect, test } from "bun:test";
import { course, curriculum, job, materialUpload, user, type Db } from "@tutorio/db";
import { createTestDb } from "@tutorio/db/testing";
import { JOB_BUILD_STUDY_PACK } from "@tutorio/learning";
import { makeStudyPackFlow } from "./study-pack-actions";

const NOW = new Date("2026-12-18T10:00:00Z");

async function setup(): Promise<Db> {
  const db = await createTestDb();
  await db.insert(user).values([
    { id: "alice", name: "Alice", email: "alice@example.com" },
    { id: "bob", name: "Bob", email: "bob@example.com" },
  ]);
  await db.insert(curriculum).values({ id: "cur", slug: "cur", title: "Cur", version: "1", status: "generated", createdBy: "alice" });
  await db.insert(course).values({ id: "course-alice", userId: "alice", curriculumId: "cur" });
  const file = { userId: "alice", courseId: "course-alice", fileName: "f.pdf", mimeType: "application/pdf", sizeBytes: 1, storageKey: "k" };
  await db.insert(materialUpload).values([
    { ...file, id: "up1", status: "ready" },
    { ...file, id: "up2", status: "processing" },
  ]);
  return db;
}

describe("makeStudyPackFlow", () => {
  test("queues one study pack job for the owner's ready upload; a second press is deduped", async () => {
    const db = await setup();
    const first = await makeStudyPackFlow(db, "alice", "up1", NOW);
    const second = await makeStudyPackFlow(db, "alice", "up1", NOW);
    expect(first.ok).toBe(true);
    expect(second.ok).toBe(true);
    if (first.ok && second.ok) expect(second.value.jobId).toBe(first.value.jobId);
    const rows = await db.select().from(job);
    expect(rows.map((r) => ({ kind: r.kind, userId: r.userId, payload: r.payload }))).toEqual([{ kind: JOB_BUILD_STUDY_PACK, userId: "alice", payload: { uploadId: "up1" } }]);
  });

  test("refuses an upload the student does not own, or one that isn't ready", async () => {
    const db = await setup();
    expect((await makeStudyPackFlow(db, "bob", "up1", NOW)).ok).toBe(false);
    expect((await makeStudyPackFlow(db, "alice", "up2", NOW)).ok).toBe(false);
    expect((await makeStudyPackFlow(db, "alice", "missing", NOW)).ok).toBe(false);
    expect(await db.select().from(job)).toEqual([]);
  });
});
