import { describe, expect, test } from "bun:test";
import { course, createFlashcards, curriculum, getFlashcard, insertMaterialChunks, job, materialUpload, user, type Db } from "@tutorio/db";
import { createTestDb } from "@tutorio/db/testing";
import { JOB_BUILD_FLASHCARDS } from "@tutorio/learning";
import { makeFlashcardsFlow, reviewFlashcardFlow } from "./flashcard-actions";

const NOW = new Date("2026-12-18T10:00:00Z");

async function setup(): Promise<{ db: Db; cardId: string }> {
  const db = await createTestDb();
  await db.insert(user).values([
    { id: "alice", name: "Alice", email: "alice@example.com" },
    { id: "bob", name: "Bob", email: "bob@example.com" },
  ]);
  await db.insert(curriculum).values({ id: "cur", slug: "cur", title: "Cur", version: "1", status: "generated", createdBy: "alice" });
  await db.insert(course).values({ id: "course-alice", userId: "alice", curriculumId: "cur" });
  await db.insert(materialUpload).values({ id: "up1", userId: "alice", courseId: "course-alice", fileName: "f.pdf", mimeType: "application/pdf", sizeBytes: 1, storageKey: "k", status: "ready" });
  await insertMaterialChunks(db, "alice", "up1", { courseId: "course-alice" }, [{ id: "c1", position: 0, text: "A base case stops recursion." }]);
  const [card] = await createFlashcards(db, "alice", "up1", [{ chunkId: "c1", page: null, front: "Q", back: "A", sourceQuote: "a base case stops" }], NOW);
  if (card === undefined) throw new Error("card missing");
  return { db, cardId: card.id };
}

describe("flashcard flows", () => {
  test("a review reschedules the owner's card; another student's id is not found", async () => {
    const { db, cardId } = await setup();
    const ok = await reviewFlashcardFlow(db, "alice", { flashcardId: cardId, rating: "good", userId: "bob" }, NOW);
    expect(ok.ok).toBe(true);
    expect((await getFlashcard(db, "alice", cardId))?.reps).toBe(1);
    const other = await reviewFlashcardFlow(db, "bob", { flashcardId: cardId, rating: "easy" }, NOW);
    expect(other.ok).toBe(false);
    expect((await getFlashcard(db, "alice", cardId))?.reps).toBe(1);
    expect((await reviewFlashcardFlow(db, "alice", { flashcardId: cardId, rating: "perfect" }, NOW)).ok).toBe(false);
  });

  test("make flashcards queues one job for the owner's ready upload only", async () => {
    const { db } = await setup();
    expect((await makeFlashcardsFlow(db, "bob", "up1", NOW)).ok).toBe(false);
    expect((await makeFlashcardsFlow(db, "alice", "up1", NOW)).ok).toBe(true);
    expect((await makeFlashcardsFlow(db, "alice", "up1", NOW)).ok).toBe(true);
    const rows = await db.select().from(job);
    expect(rows.map((r) => ({ kind: r.kind, userId: r.userId, payload: r.payload }))).toEqual([{ kind: JOB_BUILD_FLASHCARDS, userId: "alice", payload: { uploadId: "up1" } }]);
  });
});
