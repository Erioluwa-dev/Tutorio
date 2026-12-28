import { FLASHCARD_RATINGS } from "@tutorio/core";
import { enqueueJob, listFlashcardSourceChunks, recordReview, type Db } from "@tutorio/db";
import { JOB_BUILD_FLASHCARDS } from "@tutorio/learning";
import { z } from "zod";
import type { Outcome } from "./learning-actions";

const reviewSchema = z.object({ flashcardId: z.string().min(1), rating: z.enum(FLASHCARD_RATINGS) });

/**
 * Rates one card for the signed-in student. The user id comes from the session and `recordReview` only touches that
 * user's card, so another student's card id reads as not found. Reviews only reschedule cards; mastery is untouched.
 */
export async function reviewFlashcardFlow(db: Db, userId: string, raw: unknown, now: Date): Promise<Outcome<{ dueAt: string }>> {
  const parsed = reviewSchema.safeParse(raw);
  if (!parsed.success) return { ok: false, message: "Please try again." };
  const card = await recordReview(db, userId, parsed.data.flashcardId, parsed.data.rating, now);
  if (card === null) return { ok: false, message: "That card is no longer in your deck.", refresh: true };
  return { ok: true, value: { dueAt: card.dueAt.toISOString() } };
}

/** Queues `flashcards.build` for one of the student's ready uploads. A second press while one is queued is a no-op. */
export async function makeFlashcardsFlow(db: Db, userId: string, uploadId: string, now: Date): Promise<Outcome<{ jobId: string }>> {
  const chunks = await listFlashcardSourceChunks(db, userId, uploadId);
  if (chunks.length === 0) return { ok: false, message: "This file isn't ready for flashcards yet." };
  const { id } = await enqueueJob(db, { kind: JOB_BUILD_FLASHCARDS, userId, dedupeKey: `${userId}:${uploadId}`, payload: { uploadId } }, now);
  return { ok: true, value: { jobId: id } };
}
