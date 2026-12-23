import { newFlashcardState, scheduleFlashcard, type FlashcardRating } from "@tutorio/core";
import { and, asc, count, eq, inArray, lte } from "drizzle-orm";
import type { Db } from "../client";
import { materialChunk, materialUpload } from "../schema";
import { flashcard, flashcardReview } from "../schema/flashcards";
import { materialChunkPage } from "../schema/material-pages";
import { newId } from "./ids";
import type { MaterialOwner } from "./materials";

export type FlashcardRow = typeof flashcard.$inferSelect;

export interface NewFlashcard {
  chunkId: string;
  page: number | null;
  front: string;
  back: string;
  sourceQuote: string;
}

const ownerOfCard = (owner: MaterialOwner) => ("courseId" in owner ? eq(flashcard.courseId, owner.courseId) : eq(flashcard.moduleId, owner.moduleId));

/**
 * Stores cards for one of the user's uploads. The owner (course or module) is copied from the upload, never taken
 * from the caller. Every card's chunk must belong to that upload, or nothing is stored. A card whose front already
 * exists for the upload is skipped, so a rebuild keeps review history. Returns the cards actually inserted.
 */
export async function createFlashcards(db: Db, userId: string, uploadId: string, cards: readonly NewFlashcard[], now: Date): Promise<FlashcardRow[]> {
  if (cards.length === 0) return [];
  const [upload] = await db
    .select({ courseId: materialUpload.courseId, moduleId: materialUpload.moduleId })
    .from(materialUpload)
    .where(and(eq(materialUpload.id, uploadId), eq(materialUpload.userId, userId)));
  if (upload === undefined) return [];
  const chunkIds = [...new Set(cards.map((c) => c.chunkId))];
  const owned = await db
    .select({ id: materialChunk.id })
    .from(materialChunk)
    .where(and(eq(materialChunk.userId, userId), eq(materialChunk.uploadId, uploadId), inArray(materialChunk.id, chunkIds)));
  if (owned.length !== chunkIds.length) return [];
  const start = newFlashcardState(now);
  return db
    .insert(flashcard)
    .values(
      cards.map((c) => ({
        id: newId(),
        userId,
        courseId: upload.courseId,
        moduleId: upload.moduleId,
        uploadId,
        chunkId: c.chunkId,
        page: c.page,
        front: c.front,
        back: c.back,
        sourceQuote: c.sourceQuote,
        ease: start.ease,
        intervalDays: start.intervalDays,
        reps: start.reps,
        lapses: start.lapses,
        dueAt: start.dueAt,
        createdAt: now,
      })),
    )
    .onConflictDoNothing({ target: [flashcard.uploadId, flashcard.front] })
    .returning();
}

export interface FlashcardSourceChunk {
  id: string;
  position: number;
  text: string;
  /** First page the passage sits on, when the upload had pages. */
  page: number | null;
}

/** The passages of one of the user's ready uploads, in order, with their first page. Empty when the upload is not theirs or not ready. */
export async function listFlashcardSourceChunks(db: Db, userId: string, uploadId: string): Promise<FlashcardSourceChunk[]> {
  return db
    .select({ id: materialChunk.id, position: materialChunk.position, text: materialChunk.text, page: materialChunkPage.pageFrom })
    .from(materialChunk)
    .innerJoin(materialUpload, eq(materialUpload.id, materialChunk.uploadId))
    .leftJoin(materialChunkPage, eq(materialChunkPage.chunkId, materialChunk.id))
    .where(and(eq(materialChunk.userId, userId), eq(materialUpload.userId, userId), eq(materialUpload.id, uploadId), eq(materialUpload.status, "ready")))
    .orderBy(asc(materialChunk.position));
}

/** Every card the user has in one course or module, in upload then creation order. */
export async function listDeck(db: Db, userId: string, owner: MaterialOwner): Promise<FlashcardRow[]> {
  return db
    .select()
    .from(flashcard)
    .where(and(eq(flashcard.userId, userId), ownerOfCard(owner)))
    .orderBy(asc(flashcard.uploadId), asc(flashcard.createdAt), asc(flashcard.id));
}

/** Cards due at or before `now`, earliest first; across all the user's decks unless an owner is given. */
export async function listDueFlashcards(db: Db, userId: string, now: Date, owner?: MaterialOwner, limit = 100): Promise<FlashcardRow[]> {
  return db
    .select()
    .from(flashcard)
    .where(and(eq(flashcard.userId, userId), lte(flashcard.dueAt, now), owner === undefined ? undefined : ownerOfCard(owner)))
    .orderBy(asc(flashcard.dueAt), asc(flashcard.id))
    .limit(limit);
}

/** How many cards are due at or before `now` ("flashcards due today" when `now` is the end of today). */
export async function countDueFlashcards(db: Db, userId: string, now: Date, owner?: MaterialOwner): Promise<number> {
  const [row] = await db
    .select({ n: count() })
    .from(flashcard)
    .where(and(eq(flashcard.userId, userId), lte(flashcard.dueAt, now), owner === undefined ? undefined : ownerOfCard(owner)));
  return row?.n ?? 0;
}

export async function getFlashcard(db: Db, userId: string, flashcardId: string): Promise<FlashcardRow | null> {
  const [row] = await db.select().from(flashcard).where(and(eq(flashcard.id, flashcardId), eq(flashcard.userId, userId)));
  return row ?? null;
}

/** Applies one rating with `scheduleFlashcard` and logs it. Null when the card is not the user's. */
export async function recordReview(db: Db, userId: string, flashcardId: string, rating: FlashcardRating, now: Date): Promise<FlashcardRow | null> {
  return db.transaction(async (tx) => {
    const [current] = await tx
      .select()
      .from(flashcard)
      .where(and(eq(flashcard.id, flashcardId), eq(flashcard.userId, userId)))
      .for("update");
    if (current === undefined) return null;
    const next = scheduleFlashcard(current, rating, now);
    const [updated] = await tx
      .update(flashcard)
      .set({ ease: next.ease, intervalDays: next.intervalDays, reps: next.reps, lapses: next.lapses, dueAt: next.dueAt })
      .where(and(eq(flashcard.id, flashcardId), eq(flashcard.userId, userId)))
      .returning();
    await tx.insert(flashcardReview).values({ id: newId(), userId, flashcardId, rating, reviewedAt: now });
    return updated ?? null;
  });
}
