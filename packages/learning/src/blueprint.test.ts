import { describe, expect, test } from "bun:test";
import {
  confirmPaper,
  createSession,
  createPastPaper,
  enrolInModule,
  ensureModuleCourse,
  materialUpload,
  module,
  masteryRecord,
  storeModuleMap,
  storePaperExtraction,
  user,
  type Db,
} from "@tutorio/db";
import { createTestDb } from "@tutorio/db/testing";
import { createSession as newSessionState, type Curriculum } from "@tutorio/core";
import { moduleBlueprint } from "./blueprint";
import { createLearningService } from "./service";
import { createFakeGateway } from "./test-support";
import { emptyExt, withExt } from "./ext";

const NOW = new Date("2026-02-01T12:00:00Z");
const CURRICULUM: Curriculum = {
  id: "cur-blueprint",
  slug: "cur-blueprint",
  title: "Blueprint test course",
  version: "1",
  status: "generated",
  concepts: [
    { id: "topic-a", curriculum_id: "cur-blueprint", name: "Topic A", description: "A", prerequisite_concept_ids: [], difficulty: 1 },
    { id: "topic-b", curriculum_id: "cur-blueprint", name: "Topic B", description: "B", prerequisite_concept_ids: [], difficulty: 1 },
    { id: "topic-c", curriculum_id: "cur-blueprint", name: "Topic C", description: "C", prerequisite_concept_ids: [], difficulty: 1 },
  ],
  questions: [],
  misconceptions: [],
};

async function addConfirmedPaper(db: Db, userId: string, conceptId: string, marks: number, year: number): Promise<void> {
  const uploadId = `upload-${userId}-${String(year)}`;
  await db.insert(materialUpload).values({ id: uploadId, userId, moduleId: "mod-blueprint", kind: "past_paper", fileName: `${userId}.pdf`, mimeType: "application/pdf", sizeBytes: 10, storageKey: `key-${userId}-${String(year)}`, status: "ready" });
  const paper = await createPastPaper(db, { uploadId, userId, moduleId: "mod-blueprint", status: "extracting" }, NOW);
  expect(await storePaperExtraction(db, {
    paperId: paper.id,
    curriculumId: CURRICULUM.id,
    meta: { year, session: `${String(year)}/${String(year + 1)}`, semester: "first", label: `${userId} paper` },
    stems: [],
    items: [{ number: "1", stemKey: null, prompt: `A unique question for ${userId}`, itemType: "exact_value", marks, options: [], language: "python", diagramNote: null, needsDiagram: false, conceptIds: [conceptId], printedAnswer: null }],
  }, NOW)).toBe(true);
  expect((await confirmPaper(db, userId, paper.id, NOW)).ok).toBe(true);
}

describe("moduleBlueprint", () => {
  test("uses only the requesting learner's confirmed visible past-paper items", async () => {
    const db = await createTestDb();
    await db.insert(user).values(["alice", "bob"].map((id) => ({ id, name: id, email: `${id}@example.com` })));
    await db.insert(module).values({ id: "mod-blueprint", institution: "UNILAG", programme: "CS", level: 100, semester: "first", code: "BPT101", title: "Blueprint", topics: ["Topic A", "Topic B"], domain: "math" });
    await enrolInModule(db, "alice", "mod-blueprint");
    await enrolInModule(db, "bob", "mod-blueprint");
    await storeModuleMap(db, { moduleId: "mod-blueprint", curriculum: CURRICULUM, builtBy: "alice", builtFrom: { outline: true, syllabusFiles: 0, notesFiles: 0 }, outlineTopics: new Map([["topic-a", 1], ["topic-b", 2], ["topic-c", 3]]) });
    await addConfirmedPaper(db, "alice", "topic-a", 2, 2023);
    await addConfirmedPaper(db, "alice", "topic-b", 4, 2024);
    await addConfirmedPaper(db, "alice", "topic-c", 10, 2025);
    await addConfirmedPaper(db, "bob", "topic-b", 50, 2025);

    const alice = await moduleBlueprint(db, "alice", "mod-blueprint");
    expect(alice.papers).toBe(3);
    expect(alice.basis).toBe("marks");
    expect(alice.concepts.map(({ conceptId, totalMarks, papers }) => [conceptId, totalMarks, papers])).toEqual([
      ["topic-a", 2, 1],
      ["topic-b", 4, 1],
      ["topic-c", 10, 1],
    ]);
    const bob = await moduleBlueprint(db, "bob", "mod-blueprint");
    expect(bob.papers).toBe(1);
    expect(bob.concepts.map(({ conceptId, totalMarks, papers }) => [conceptId, totalMarks, papers])).toEqual([
      ["topic-a", 0, 0],
      ["topic-b", 50, 1],
      ["topic-c", 0, 0],
    ]);

    await db.insert(masteryRecord).values({ id: "alice-a-proficient", userId: "alice", conceptId: "topic-a", state: "PROFICIENT" });
    const courseId = await ensureModuleCourse(db, "alice", "mod-blueprint", CURRICULUM.id);
    const learning = createLearningService({ db, gateway: createFakeGateway().gateway, now: () => NOW });
    const feedback = withExt({ ...newSessionState("topic-a"), status: "FEEDBACK", feedback: { from: "transfer", outcome: "correct" } }, emptyExt());
    const session = await createSession(db, "alice", { courseId, targetConceptId: "topic-a", state: feedback });
    if (session === null) throw new Error("expected a module learning session");
    const summary = await learning.continue("alice", session.id);
    expect(summary).toMatchObject({
      ok: true,
      value: { kind: "mastery_summary", nextAction: { action: "advance", conceptId: "topic-c" } },
    });
    const advanced = await learning.continue("alice", session.id, { deferExplanation: true });
    expect(advanced).toMatchObject({
      ok: true,
      value: { kind: "teaching", conceptId: "topic-c" },
    });
  });
});
