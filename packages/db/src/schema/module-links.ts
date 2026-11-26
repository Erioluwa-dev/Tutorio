import { sql } from "drizzle-orm";
import { check, index, pgTable, primaryKey, real, text, timestamp } from "drizzle-orm/pg-core";
import { concept, module } from "../schema";

export const modulePrerequisite = pgTable("module_prerequisite", {
  moduleId: text("module_id").notNull().references(() => module.id, { onDelete: "cascade" }),
  prerequisiteModuleId: text("prerequisite_module_id").notNull().references(() => module.id, { onDelete: "cascade" }),
}, (t) => [
  primaryKey({ columns: [t.moduleId, t.prerequisiteModuleId] }),
  check("module_prerequisite_distinct", sql`${t.moduleId} <> ${t.prerequisiteModuleId}`),
]);

export const crossConceptPrerequisite = pgTable("cross_concept_prerequisite", {
  conceptId: text("concept_id").notNull().references(() => concept.id, { onDelete: "cascade" }),
  prerequisiteConceptId: text("prerequisite_concept_id").notNull().references(() => concept.id, { onDelete: "cascade" }),
  source: text("source", { enum: ["linker", "human"] }).notNull(),
  confidence: real("confidence"),
  createdAt: timestamp("created_at", { withTimezone: true, mode: "date" }).notNull().defaultNow(),
}, (t) => [
  primaryKey({ columns: [t.conceptId, t.prerequisiteConceptId] }),
  index("cross_concept_prerequisite_reverse_idx").on(t.prerequisiteConceptId),
  check("cross_concept_prerequisite_source", sql`${t.source} in ('linker', 'human')`),
]);
