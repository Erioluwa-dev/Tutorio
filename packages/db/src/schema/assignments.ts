import { sql } from "drizzle-orm";
import { check, index, integer, jsonb, pgEnum, pgTable, primaryKey, text, timestamp, uniqueIndex } from "drizzle-orm/pg-core";
import { attempt, materialUpload, module, question, user } from "../schema";

const ts = (name: string) => timestamp(name, { withTimezone: true, mode: "date" });
export const assignmentModeEnum = pgEnum("assignment_mode", ["guided", "help"]);

export const assignment = pgTable("assignment", {
  id: text("id").primaryKey(),
  userId: text("user_id").notNull().references(() => user.id, { onDelete: "cascade" }),
  moduleId: text("module_id").notNull().references(() => module.id, { onDelete: "cascade" }),
  uploadId: text("upload_id").references(() => materialUpload.id, { onDelete: "set null" }),
  title: text("title").notNull(),
  dueAt: ts("due_at"),
  mode: assignmentModeEnum("mode").notNull().default("guided"),
  modeLockedBy: text("mode_locked_by"),
  status: text("status").notNull().default("review"),
  createdAt: ts("created_at").notNull().defaultNow(),
  updatedAt: ts("updated_at").notNull().defaultNow(),
}, (t) => [index("assignment_user_module_idx").on(t.userId, t.moduleId, t.createdAt), check("assignment_title_len", sql`char_length(${t.title}) BETWEEN 1 AND 120`), check("assignment_status_valid", sql`${t.status} IN ('review', 'ready')`)]);

export const assignmentItem = pgTable("assignment_item", {
  id: text("id").primaryKey(),
  assignmentId: text("assignment_id").notNull().references(() => assignment.id, { onDelete: "cascade" }),
  position: integer("position").notNull(),
  questionId: text("question_id").notNull().references(() => question.id, { onDelete: "restrict" }),
  hintsUsed: integer("hints_used").notNull().default(0),
  helpViewedAt: ts("help_viewed_at"),
  workedSolution: jsonb("worked_solution").$type<{ steps: string[]; finalAnswer: string | null; verified: boolean; keyVersion: number; keyStatus: string | null } | null>(),
  lastAttemptId: text("last_attempt_id").references(() => attempt.id, { onDelete: "set null" }),
  createdAt: ts("created_at").notNull().defaultNow(),
}, (t) => [uniqueIndex("assignment_item_position_uq").on(t.assignmentId, t.position), uniqueIndex("assignment_item_question_uq").on(t.assignmentId, t.questionId), check("assignment_item_hints_range", sql`${t.hintsUsed} BETWEEN 0 AND 4`)]);

export const assignmentDailyUsage = pgTable("assignment_daily_usage", {
  userId: text("user_id").notNull().references(() => user.id, { onDelete: "cascade" }),
  day: text("day").notNull(),
  mode: assignmentModeEnum("mode").notNull(),
  used: integer("used").notNull(),
}, (t) => [primaryKey({ columns: [t.userId, t.day, t.mode] })]);
