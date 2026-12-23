import { sql } from "drizzle-orm";
import type { FlashcardRating } from "@tutorio/core";
import { check, index, integer, pgTable, real, text, timestamp, uniqueIndex } from "drizzle-orm/pg-core";
import { course, materialChunk, materialUpload, module, user } from "../schema";

const ts = (name: string) => timestamp(name, { withTimezone: true, mode: "date" });

/**
 * A recall card built from one passage of a student's upload (P-005). Owned by a course or a module (exactly one),
 * like the upload it came from; deleting the upload deletes its cards. Scheduling state sits on the card itself.
 * Cards never feed mastery.
 */
export const flashcard = pgTable(
  "flashcard",
  {
    id: text("id").primaryKey(),
    userId: text("user_id").notNull().references(() => user.id, { onDelete: "cascade" }),
    courseId: text("course_id").references(() => course.id, { onDelete: "cascade" }),
    moduleId: text("module_id").references(() => module.id, { onDelete: "cascade" }),
    uploadId: text("upload_id").notNull().references(() => materialUpload.id, { onDelete: "cascade" }),
    chunkId: text("chunk_id").notNull().references(() => materialChunk.id, { onDelete: "cascade" }),
    page: integer("page"),
    front: text("front").notNull(),
    back: text("back").notNull(),
    sourceQuote: text("source_quote").notNull(),
    ease: real("ease").notNull(),
    intervalDays: integer("interval_days").notNull().default(0),
    reps: integer("reps").notNull().default(0),
    lapses: integer("lapses").notNull().default(0),
    dueAt: ts("due_at").notNull(),
    createdAt: ts("created_at").notNull().defaultNow(),
  },
  (t) => [
    check("flashcard_one_owner", sql`num_nonnulls(${t.courseId}, ${t.moduleId}) = 1`),
    check("flashcard_page_ck", sql`${t.page} is null or ${t.page} > 0`),
    uniqueIndex("flashcard_upload_front_uq").on(t.uploadId, t.front),
    index("flashcard_user_due_idx").on(t.userId, t.dueAt),
    index("flashcard_user_course_idx").on(t.userId, t.courseId),
    index("flashcard_user_module_idx").on(t.userId, t.moduleId),
  ],
);

export const flashcardReview = pgTable(
  "flashcard_review",
  {
    id: text("id").primaryKey(),
    userId: text("user_id").notNull().references(() => user.id, { onDelete: "cascade" }),
    flashcardId: text("flashcard_id").notNull().references(() => flashcard.id, { onDelete: "cascade" }),
    rating: text("rating").$type<FlashcardRating>().notNull(),
    reviewedAt: ts("reviewed_at").notNull(),
  },
  (t) => [
    check("flashcard_review_rating_ck", sql`${t.rating} in ('again', 'hard', 'good', 'easy')`),
    index("flashcard_review_card_idx").on(t.flashcardId, t.reviewedAt),
  ],
);
