import { index, integer, jsonb, pgEnum, pgTable, primaryKey, text, timestamp, uniqueIndex } from "drizzle-orm/pg-core";
import { concept, course, curriculum, module, user } from "../schema";

const ts = (name: string) => timestamp(name, { withTimezone: true, mode: "date" });

export const conceptGenerationStatusEnum = pgEnum("concept_generation_status", ["pending", "generating", "ready", "failed"]);
export type ConceptGenerationStatus = (typeof conceptGenerationStatusEnum.enumValues)[number];

/** What a module's map was built from. Counts only: no file names and no text. */
export interface ModuleBuiltFrom {
  outline: boolean;
  syllabusFiles: number;
  notesFiles: number;
}

/** A module's one shared concept map: a generated curriculum linked to the module (D-13). */
export const moduleCurriculum = pgTable("module_curriculum", {
  moduleId: text("module_id").primaryKey().references(() => module.id, { onDelete: "cascade" }),
  curriculumId: text("curriculum_id").notNull().unique().references(() => curriculum.id, { onDelete: "cascade" }),
  builtBy: text("built_by").references(() => user.id, { onDelete: "set null" }),
  builtFrom: jsonb("built_from").$type<ModuleBuiltFrom>().notNull(),
  createdAt: ts("created_at").notNull().defaultNow(),
});

/** Which module a concept of the map belongs to, and the outline topic it came from (1-based; null when the planner added it). */
export const moduleConcept = pgTable(
  "module_concept",
  {
    conceptId: text("concept_id").primaryKey().references(() => concept.id, { onDelete: "cascade" }),
    moduleId: text("module_id").notNull().references(() => module.id, { onDelete: "cascade" }),
    outlineTopic: integer("outline_topic"),
  },
  (t) => [index("module_concept_module_idx").on(t.moduleId)],
);

/** Questions are written lazily, per concept (D-13), and this is where each concept stands. */
export const conceptGenerationState = pgTable("concept_generation_state", {
  conceptId: text("concept_id").primaryKey().references(() => concept.id, { onDelete: "cascade" }),
  status: conceptGenerationStatusEnum("status").notNull().default("pending"),
  attempts: integer("attempts").notNull().default(0),
  lastAttemptAt: ts("last_attempt_at"),
  readyAt: ts("ready_at"),
});

/** A student's own course for a module: one row per student and module. */
export const moduleCourse = pgTable(
  "module_course",
  {
    courseId: text("course_id").primaryKey().references(() => course.id, { onDelete: "cascade" }),
    moduleId: text("module_id").notNull().references(() => module.id, { onDelete: "cascade" }),
    userId: text("user_id").notNull().references(() => user.id, { onDelete: "cascade" }),
  },
  (t) => [uniqueIndex("module_course_user_module_uq").on(t.userId, t.moduleId)],
);

/**
 * A student's private overlay for a module (D-42): one curriculum and one course, holding the concepts that came from
 * their accepted class-drop topics. Neither is linked to the module's shared map (`module_curriculum`, `module_concept`).
 */
export const moduleOverlay = pgTable(
  "module_overlay",
  {
    userId: text("user_id").notNull().references(() => user.id, { onDelete: "cascade" }),
    moduleId: text("module_id").notNull().references(() => module.id, { onDelete: "cascade" }),
    curriculumId: text("curriculum_id").notNull().unique().references(() => curriculum.id, { onDelete: "cascade" }),
    courseId: text("course_id").notNull().unique().references(() => course.id, { onDelete: "cascade" }),
  },
  (t) => [primaryKey({ columns: [t.userId, t.moduleId] })],
);

/** Shared concepts an overlay concept builds on: the covered concepts of the drop it came from. Not part of `concept_prerequisite`, which stays within one curriculum. */
export const overlayConceptPrerequisite = pgTable(
  "overlay_concept_prerequisite",
  {
    conceptId: text("concept_id").notNull().references(() => concept.id, { onDelete: "cascade" }),
    prerequisiteConceptId: text("prerequisite_concept_id").notNull().references(() => concept.id, { onDelete: "cascade" }),
  },
  (t) => [primaryKey({ columns: [t.conceptId, t.prerequisiteConceptId] })],
);
