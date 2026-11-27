import { sql } from "drizzle-orm";
import { check, index, pgTable, text, timestamp, uniqueIndex } from "drizzle-orm/pg-core";
import { materialUpload, module, user } from "../schema";

const ts = (name: string) => timestamp(name, { withTimezone: true, mode: "date" });

/** A student's single active, confirmed exam date for an enrolled module. */
export const moduleExam = pgTable("module_exam", {
  id: text("id").primaryKey(),
  userId: text("user_id").notNull().references(() => user.id, { onDelete: "cascade" }),
  moduleId: text("module_id").notNull().references(() => module.id, { onDelete: "cascade" }),
  examAt: ts("exam_at").notNull(),
  format: text("format"),
  source: text("source").notNull(),
  uploadId: text("upload_id").references(() => materialUpload.id, { onDelete: "set null" }),
  confirmedAt: ts("confirmed_at").notNull(),
  createdAt: ts("created_at").notNull().defaultNow(),
  updatedAt: ts("updated_at").notNull().defaultNow(),
}, (t) => [
  uniqueIndex("module_exam_user_module_uq").on(t.userId, t.moduleId),
  index("module_exam_user_idx").on(t.userId),
  check("module_exam_format_length_ck", sql`${t.format} is null or char_length(${t.format}) <= 40`),
  check("module_exam_source_ck", sql`${t.source} in ('timetable', 'manual')`),
]);

/** Unconfirmed timetable proposals remain private to their uploader until explicitly reviewed. */
export const examProposal = pgTable("exam_proposal", {
  id: text("id").primaryKey(),
  userId: text("user_id").notNull().references(() => user.id, { onDelete: "cascade" }),
  moduleId: text("module_id").notNull().references(() => module.id, { onDelete: "cascade" }),
  examAt: ts("exam_at").notNull(),
  format: text("format"),
  venue: text("venue"),
  uploadId: text("upload_id").notNull().references(() => materialUpload.id, { onDelete: "cascade" }),
  createdAt: ts("created_at").notNull().defaultNow(),
}, (t) => [index("exam_proposal_user_module_idx").on(t.userId, t.moduleId), uniqueIndex("exam_proposal_source_uq").on(t.userId, t.moduleId, t.uploadId, t.examAt)]);
