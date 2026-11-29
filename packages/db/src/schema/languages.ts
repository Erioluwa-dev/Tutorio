import { sql } from "drizzle-orm";
import { check, integer, pgTable, primaryKey, text, timestamp } from "drizzle-orm/pg-core";
import { codeLanguageEnum, module, question, user } from "../schema";

const ts = (name: string) => timestamp(name, { withTimezone: true, mode: "date" });

export const moduleLanguage = pgTable("module_language", {
  moduleId: text("module_id").notNull().references(() => module.id, { onDelete: "cascade" }),
  language: codeLanguageEnum("language").notNull(),
  position: integer("position").notNull(),
}, (t) => [primaryKey({ columns: [t.moduleId, t.language] })]);

export const moduleLanguageChoice = pgTable("module_language_choice", {
  userId: text("user_id").notNull().references(() => user.id, { onDelete: "cascade" }),
  moduleId: text("module_id").notNull().references(() => module.id, { onDelete: "cascade" }),
  language: codeLanguageEnum("language").notNull(),
  updatedAt: ts("updated_at").notNull().defaultNow(),
}, (t) => [primaryKey({ columns: [t.userId, t.moduleId] })]);

export const questionLanguageTag = pgTable("question_language_tag", {
  questionId: text("question_id").primaryKey().references(() => question.id, { onDelete: "cascade" }),
  tag: text("tag").notNull(),
}, (t) => [check("question_language_tag_tag_check", sql`${t.tag} in ('python', 'c', 'neutral')`)]);

