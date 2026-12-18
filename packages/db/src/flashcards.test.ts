import { describe, expect, test } from "bun:test";
import { unilagCs100FirstSemester } from "@tutorio/content";
import { eq } from "drizzle-orm";
import {
  countDueFlashcards,
  course,
  createFlashcards,
  curriculum,
  deleteMaterialUpload,
  enrolInModule,
  flashcard,
  flashcardReview,
  insertMaterialChunkPages,
  insertMaterialChunks,
  listFlashcardSourceChunks,
  listDeck,
  listDueFlashcards,
  listModules,
  materialUpload,
  recordReview,
  seedModules,
  user,
  type Db,
} from "./index";
import { createTestDb } from "./testing";

const NOW = new Date("2026-12-18T10:00:00Z");
const DAY = 86_400_000;
const FIRST = { institution: "UNILAG", level: 100, semester: "first" } as const;

interface Ctx {
  db: Db;
  mth: string;
}

async function setup(): Promise<Ctx> {
  const db = await createTestDb();
  await seedModules(db, unilagCs100FirstSemester);
  await db.insert(user).values([
    { id: "alice", name: "Alice", email: "alice@example.com" },
    { id: "bob", name: "Bob", email: "bob@example.com" },
  ]);
  await db.insert(curriculum).values({ id: "cur", slug: "cur", title: "Cur", version: "1", status: "generated", createdBy: "alice" });
  await db.insert(course).values({ id: "course-alice", userId: "alice", curriculumId: "cur" });
  const modules = await listModules(db, FIRST);
  const mth = modules.find((m) => m.code === "MTH101")?.id ?? "";
  await enrolInModule(db, "alice", mth);
  const upload = { userId: "alice", fileName: "f.pdf", mimeType: "application/pdf", sizeBytes: 1, status: "ready" as const };
  await db.insert(materialUpload).values({ ...upload, id: "up-course", storageKey: "k1", courseId: "course-alice" });
  await db.insert(materialUpload).values({ ...upload, id: "up-module", storageKey: "k2", moduleId: mth });
  await insertMaterialChunks(db, "alice", "up-course", { courseId: "course-alice" }, [{ id: "c1", position: 0, text: "A base case stops recursion." }]);
  await insertMaterialChunks(db, "alice", "up-module", { moduleId: mth }, [{ id: "m1", position: 0, text: "A limit describes approach." }]);
  return { db, mth };
}

const card = (front: string, chunkId = "c1") => ({ chunkId, page: 2, front, back: `${front} answer`, sourceQuote: "base case" });

describe("flashcards repo", () => {
  test("createFlashcards takes the owner from the upload and starts cards due now", async () => {
    const { db } = await setup();
    const rows = await createFlashcards(db, "alice", "up-course", [card("Q1"), card("Q2")], NOW);
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({ courseId: "course-alice", moduleId: null, reps: 0, ease: 2.5, dueAt: NOW });
  });

  test("createFlashcards refuses another user's upload and chunks from another upload", async () => {
    const { db } = await setup();
    expect(await createFlashcards(db, "bob", "up-course", [card("Q1")], NOW)).toEqual([]);
    expect(await createFlashcards(db, "alice", "up-course", [card("Q1", "m1")], NOW)).toEqual([]);
  });

  test("a rebuild does not duplicate a card with the same front", async () => {
    const { db } = await setup();
    await createFlashcards(db, "alice", "up-course", [card("Q1")], NOW);
    await createFlashcards(db, "alice", "up-course", [card("Q1"), card("Q2")], NOW);
    expect(await listDeck(db, "alice", { courseId: "course-alice" })).toHaveLength(2);
  });

  test("listDeck is scoped to user and owner", async () => {
    const { db, mth } = await setup();
    await createFlashcards(db, "alice", "up-course", [card("Q1")], NOW);
    await createFlashcards(db, "alice", "up-module", [card("M1", "m1")], NOW);
    expect((await listDeck(db, "alice", { courseId: "course-alice" })).map((c) => c.front)).toEqual(["Q1"]);
    expect((await listDeck(db, "alice", { moduleId: mth })).map((c) => c.front)).toEqual(["M1"]);
    expect(await listDeck(db, "bob", { courseId: "course-alice" })).toEqual([]);
  });

  test("listDueFlashcards returns only due cards of that user, earliest first", async () => {
    const { db } = await setup();
    const [a, b] = await createFlashcards(db, "alice", "up-course", [card("Q1"), card("Q2")], NOW);
    if (a === undefined || b === undefined) throw new Error("cards missing");
    await recordReview(db, "alice", a.id, "good", NOW);
    const due = await listDueFlashcards(db, "alice", NOW);
    expect(due.map((c) => c.id)).toEqual([b.id]);
    expect(await countDueFlashcards(db, "alice", NOW)).toBe(1);
    expect(await countDueFlashcards(db, "alice", new Date(NOW.getTime() + 2 * DAY))).toBe(2);
    expect(await listDueFlashcards(db, "bob", NOW)).toEqual([]);
  });

  test("recordReview applies the schedule and logs the rating; another user cannot review", async () => {
    const { db } = await setup();
    const [a] = await createFlashcards(db, "alice", "up-course", [card("Q1")], NOW);
    if (a === undefined) throw new Error("card missing");
    expect(await recordReview(db, "bob", a.id, "easy", NOW)).toBeNull();
    const updated = await recordReview(db, "alice", a.id, "easy", NOW);
    expect(updated).toMatchObject({ reps: 1, intervalDays: 4, dueAt: new Date(NOW.getTime() + 4 * DAY) });
    const log = await db.select().from(flashcardReview).where(eq(flashcardReview.flashcardId, a.id));
    expect(log.map((r) => r.rating)).toEqual(["easy"]);
  });

  test("listFlashcardSourceChunks returns the owner's ready chunks with their first page", async () => {
    const { db } = await setup();
    await insertMaterialChunkPages(db, [{ chunkId: "c1", pageFrom: 3, pageTo: 4 }]);
    expect(await listFlashcardSourceChunks(db, "alice", "up-course")).toEqual([{ id: "c1", position: 0, text: "A base case stops recursion.", page: 3 }]);
    expect(await listFlashcardSourceChunks(db, "bob", "up-course")).toEqual([]);
    await db.update(materialUpload).set({ status: "processing" }).where(eq(materialUpload.id, "up-course"));
    expect(await listFlashcardSourceChunks(db, "alice", "up-course")).toEqual([]);
  });

  test("deleting the upload deletes its cards and reviews", async () => {
    const { db } = await setup();
    const [a] = await createFlashcards(db, "alice", "up-course", [card("Q1")], NOW);
    if (a === undefined) throw new Error("card missing");
    await recordReview(db, "alice", a.id, "good", NOW);
    await deleteMaterialUpload(db, "alice", "up-course", NOW);
    expect(await db.select().from(flashcard)).toEqual([]);
    expect(await db.select().from(flashcardReview)).toEqual([]);
  });
});
