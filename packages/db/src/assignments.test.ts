import { describe, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { confirmAssignment, createTypedAssignment, deleteAssignmentsForUpload, getAssignment, getAssignmentItem, getAssignmentQuestionState, getPracticeItem, listAssignmentItems, listAssignmentReviewQuestions, listAssignments, listVisibleExtraQuestions, markAssignmentHelpViewed, materialUpload, question, releaseUploadItems, reserveAssignmentUsage, storeModuleMap, updateAssignmentMode, user, module, type Db } from "./index";
import { createTestDb } from "./testing";

const CURRICULUM = { id: "m1-map", slug: "m1-map", title: "Intro", version: "1", status: "generated" as const, concepts: [{ id: "m1-topic", curriculum_id: "m1-map", name: "Topic", description: "A topic", prerequisite_concept_ids: [], difficulty: 2 }], questions: [], misconceptions: [] };

async function setup(): Promise<Db> {
  const db = await createTestDb();
  await db.insert(user).values({ id: "alice", name: "Alice", email: "alice@example.com" });
  await db.insert(module).values({ id: "m1", institution: "UNILAG", programme: "CS", level: 100, semester: "first", code: "CSC101", title: "Intro", topics: [], domain: "computing" });
  await storeModuleMap(db, { moduleId: "m1", curriculum: CURRICULUM, builtBy: "alice", builtFrom: { outline: true, syllabusFiles: 0, notesFiles: 0 }, outlineTopics: new Map([["m1-topic", 1]]) });
  return db;
}

describe("assignment persistence", () => {
  test("daily Guided and Help allowances are separate and never exceeded by concurrent requests", async () => {
    const db = await setup();
    const day = new Date("2026-01-01T00:00:00Z");
    const help = await Promise.all(Array.from({ length: 12 }, () => reserveAssignmentUsage(db, "alice", "help", day)));
    expect(help.filter(Boolean)).toHaveLength(10);
    expect(await reserveAssignmentUsage(db, "alice", "guided", day)).toBe(true);
    expect(await reserveAssignmentUsage(db, "alice", "help", new Date("2026-01-02T00:00:00Z"))).toBe(true);
  });

  test("defaults to Guided, remembers Help, and is scoped to its owner and module", async () => {
    const db = await setup();
    const created = await createTypedAssignment(db, { userId: "alice", moduleId: "m1", title: "Week 1", questions: [{ prompt: "Explain the topic.", conceptIds: ["m1-topic"] }] }, new Date("2026-01-01T00:00:00Z"));
    expect(created).not.toBeNull();
    if (created === null) return;
    expect(created.mode).toBe("guided");
    expect(await listAssignmentReviewQuestions(db, "alice", created.id)).toMatchObject([{ prompt: "Explain the topic." }]);
    expect(await listAssignmentReviewQuestions(db, "bob", created.id)).toEqual([]);
    expect(await confirmAssignment(db, "alice", created.id, new Date("2026-01-01T12:00:00Z"))).toBe(true);
    expect(await updateAssignmentMode(db, "alice", created.id, "help", new Date("2026-01-02T00:00:00Z"))).toBe(true);
    expect((await getAssignment(db, "alice", created.id))?.mode).toBe("help");
    expect(await getAssignment(db, "bob", created.id)).toBeNull();
    expect((await listAssignments(db, "alice", "m1")).map((a) => a.id)).toEqual([created.id]);
  });

  test("Help exposure stays attached to its item after switching back to Guided", async () => {
    const db = await setup();
    const created = await createTypedAssignment(db, { userId: "alice", moduleId: "m1", title: "Week 1", questions: [{ prompt: "Explain the concept.", conceptIds: ["m1-topic"] }] }, new Date("2026-01-01T00:00:00Z"));
    expect(created).not.toBeNull();
    if (created === null) return;
    expect(await confirmAssignment(db, "alice", created.id, new Date("2026-01-02T00:00:00Z"))).toBe(true);
    const [item] = await listAssignmentItems(db, "alice", created.id);
    expect(item).toBeDefined();
    if (item === undefined) return;
    expect(await getPracticeItem(db, "alice", item.questionId)).not.toBeNull();
    expect(await getPracticeItem(db, "bob", item.questionId)).toBeNull();
    expect(await listVisibleExtraQuestions(db, "alice", CURRICULUM.id, { includeAssignments: false })).toEqual([]);
    expect(await updateAssignmentMode(db, "alice", created.id, "help", new Date("2026-01-03T00:00:00Z"))).toBe(true);
    expect(await markAssignmentHelpViewed(db, "alice", created.id, item.questionId, { steps: ["step"], finalAnswer: "answer", verified: false, keyVersion: 0, keyStatus: "unkeyed" }, new Date("2026-01-04T00:00:00Z"))).toBe(true);
    expect(await updateAssignmentMode(db, "alice", created.id, "guided", new Date("2026-01-05T00:00:00Z"))).toBe(true);
    const state = await getAssignmentQuestionState(db, "alice", item.questionId);
    expect(state?.mode).toBe("guided");
    expect(state?.helpViewedAt).toEqual(new Date("2026-01-04T00:00:00Z"));
    await db.update(question).set({ keyVersion: 1, keyStatus: "verified" }).where(eq(question.id, item.questionId));
    const stale = await getAssignmentItem(db, "alice", created.id, item.questionId);
    expect(stale?.workedSolution?.keyVersion).toBe(0);
    expect(stale?.keyVersion).toBe(1);
    expect(await markAssignmentHelpViewed(db, "alice", created.id, item.questionId, { steps: ["checked again"], finalAnswer: "answer", verified: true, keyVersion: 1, keyStatus: "verified" }, new Date("2026-01-06T00:00:00Z"))).toBe(true);
    expect((await getAssignmentItem(db, "alice", created.id, item.questionId))?.workedSolution?.keyVersion).toBe(1);
  });

  test("deleting an uploaded assignment removes it and scrubs its private question", async () => {
    const db = await setup();
    await db.insert(materialUpload).values({ id: "upload-a", userId: "alice", moduleId: "m1", kind: "assignment", fileName: "Week 1.pdf", mimeType: "application/pdf", sizeBytes: 10, storageKey: "k-upload-a", status: "ready" });
    const created = await createTypedAssignment(db, { userId: "alice", moduleId: "m1", uploadId: "upload-a", title: "Week 1", questions: [{ prompt: "Explain the concept.", conceptIds: ["m1-topic"] }] }, new Date("2026-01-01T00:00:00Z"));
    expect(created).not.toBeNull();
    if (created === null) return;
    expect(await confirmAssignment(db, "alice", created.id, new Date("2026-01-02T00:00:00Z"))).toBe(true);
    const [item] = await listAssignmentItems(db, "alice", created.id);
    expect(item).toBeDefined();
    if (item === undefined) return;
    expect(await deleteAssignmentsForUpload(db, "alice", "upload-a")).toBe(1);
    await releaseUploadItems(db, "alice", "upload-a", new Date("2026-01-03T00:00:00Z"));
    expect(await getAssignment(db, "alice", created.id)).toBeNull();
    expect(await getPracticeItem(db, "alice", item.questionId)).toBeNull();
  });
});
