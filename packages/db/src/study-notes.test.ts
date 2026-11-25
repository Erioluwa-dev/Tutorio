import { describe, expect, test } from "bun:test";
import { recursionCurriculum } from "@tutorio/content";
import {
  countUserAgentTraces,
  getStudyNote,
  insertAgentRun,
  listStudyNotes,
  seedCurriculum,
  upsertStudyNote,
  user,
  type Db,
} from "./index";
import { createTestDb } from "./testing";

const NOW = new Date("2026-01-01T00:00:00Z");

async function setup(): Promise<Db> {
  const db = await createTestDb();
  await seedCurriculum(db, recursionCurriculum);
  await db.insert(user).values({ id: "alice", name: "alice", email: "alice@example.com" });
  await db.insert(user).values({ id: "bob", name: "bob", email: "bob@example.com" });
  return db;
}

function content() {
  return {
    schemaVersion: 1 as const,
    tldr: "Base cases stop the recursion.",
    keyIdeas: ["A base case needs no recursive call.", "Every input must reach one.", "Missing one loops forever."],
    workedExample: null,
    pitfalls: [],
    tryNext: null,
    evidence: {
      masteryState: "DEVELOPING" as const,
      attemptsCounted: 1,
      correct: 1,
      independentCorrect: 1,
      transferCorrect: 0,
      lastAttemptAt: null,
      activeMisconceptions: 0,
      asOf: NOW.toISOString(),
    },
    sources: { curriculumVersion: recursionCurriculum.version, questionIds: [], misconceptionIds: [] },
    fallback: false,
  };
}

describe("study notes", () => {
  test("get returns null when absent", async () => {
    const db = await setup();
    expect(await getStudyNote(db, "alice", "base-case")).toBeNull();
  });

  test("upsert then get round-trips", async () => {
    const db = await setup();
    const row = await upsertStudyNote(db, "alice", { conceptId: "base-case", content: content(), groundedHash: "h1" }, NOW);
    expect(row.groundedHash).toBe("h1");
    expect(await getStudyNote(db, "alice", "base-case")).toMatchObject({ groundedHash: "h1" });
  });

  test("second upsert updates instead of duplicating", async () => {
    const db = await setup();
    await upsertStudyNote(db, "alice", { conceptId: "base-case", content: content(), groundedHash: "h1" }, NOW);
    const later = new Date(NOW.getTime() + 1000);
    const updated = await upsertStudyNote(db, "alice", { conceptId: "base-case", content: content(), groundedHash: "h2" }, later);
    expect(updated.groundedHash).toBe("h2");
    expect(await listStudyNotes(db, "alice")).toHaveLength(1);
  });

  test("a late fallback cannot replace a successful saved note", async () => {
    const db = await setup();
    const conceptId = "base-case";
    const written = await upsertStudyNote(db, "alice", { conceptId, content: content(), groundedHash: "h1" }, NOW);
    const later = new Date(NOW.getTime() + 1000);
    const retained = await upsertStudyNote(db, "alice", {
      conceptId, content: { ...content(), fallback: true, keyIdeas: [] }, groundedHash: "h2",
    }, later);
    expect(retained).toEqual(written);
    expect(await getStudyNote(db, "alice", conceptId)).toEqual(written);
  });

  test("notes are isolated per user", async () => {
    const db = await setup();
    await upsertStudyNote(db, "alice", { conceptId: "base-case", content: content(), groundedHash: "h1" }, NOW);
    expect(await getStudyNote(db, "bob", "base-case")).toBeNull();
    expect(await listStudyNotes(db, "bob")).toHaveLength(0);
    expect(await listStudyNotes(db, "alice")).toHaveLength(1);
  });

  test("trace budget counts distinct traces inside the window", async () => {
    const db = await setup();
    const run = { tier: "standard", provider: "p", model: "m", status: "succeeded" as const, inputReference: "notes" };
    await insertAgentRun(db, { ...run, userId: "alice", traceId: "t1", role: "teacher.notes" });
    await insertAgentRun(db, { ...run, userId: "alice", traceId: "t1", role: "teacher.notes" });
    await insertAgentRun(db, { ...run, userId: "alice", traceId: "t2", role: "teacher.notes" });
    await insertAgentRun(db, { ...run, userId: "alice", traceId: "t3", role: "other" });
    const past = new Date("2000-01-01T00:00:00Z");
    const future = new Date("2100-01-01T00:00:00Z");
    expect(await countUserAgentTraces(db, "alice", "teacher.notes", past)).toBe(2);
    expect(await countUserAgentTraces(db, "alice", "teacher.notes", future)).toBe(0);
    expect(await countUserAgentTraces(db, "bob", "teacher.notes", past)).toBe(0);
  });
});
