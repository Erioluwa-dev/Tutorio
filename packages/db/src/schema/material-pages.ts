import { sql } from "drizzle-orm";
import { bigint, check, index, integer, jsonb, pgTable, text, timestamp, uniqueIndex } from "drizzle-orm/pg-core";
import type { ModuleSheetContent } from "@tutorio/core";
import { classDrop, materialChunk, module, user } from "../schema";

const ts = (name: string) => timestamp(name, { withTimezone: true, mode: "date" });

export const materialChunkPage = pgTable(
  "material_chunk_page",
  {
    chunkId: text("chunk_id").primaryKey().references(() => materialChunk.id, { onDelete: "cascade" }),
    pageFrom: integer("page_from").notNull(),
    pageTo: integer("page_to").notNull(),
  },
  (t) => [check("material_chunk_page_range", sql`${t.pageFrom} > 0 and ${t.pageTo} >= ${t.pageFrom}`)],
);

export type ModuleSheetKind = "summary" | "revision" | "class";

export const moduleSheet = pgTable(
  "module_sheet",
  {
    id: text("id").primaryKey(),
    userId: text("user_id").notNull().references(() => user.id, { onDelete: "cascade" }),
    moduleId: text("module_id").notNull().references(() => module.id, { onDelete: "cascade" }),
    kind: text("kind").$type<ModuleSheetKind>().notNull(),
    outlineTopic: integer("outline_topic"),
    /** Set only for a class drop's notes (CD-007, kind "class"); the notes go with the drop. */
    dropId: text("drop_id").references(() => classDrop.id, { onDelete: "cascade" }),
    content: jsonb("content").$type<ModuleSheetContent>().notNull(),
    groundedHash: text("grounded_hash").notNull(),
    traceId: text("trace_id"),
    buildOrder: bigint("build_order", { mode: "number" }).notNull().default(0),
    createdAt: ts("created_at").notNull().defaultNow(),
    updatedAt: ts("updated_at").notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("module_sheet_user_module_topic_uq").on(t.userId, t.moduleId, t.kind, sql`coalesce(${t.outlineTopic}, 0)`, sql`coalesce(${t.dropId}, '')`),
    check("module_sheet_kind_topic", sql`(${t.kind} = 'summary' and ${t.outlineTopic} is null and ${t.dropId} is null)
      or (${t.kind} = 'revision' and ${t.outlineTopic} is not null and ${t.outlineTopic} > 0 and ${t.dropId} is null)
      or (${t.kind} = 'class' and ${t.outlineTopic} is null and ${t.dropId} is not null)`),
  ],
);

/** One shared allowance for both note roles. Reservations survive a failed call. */
export const noteGenerationAttempt = pgTable(
  "note_generation_attempt",
  {
    traceId: text("trace_id").primaryKey(),
    buildOrder: bigint("build_order", { mode: "number" }).generatedAlwaysAsIdentity(),
    userId: text("user_id").notNull().references(() => user.id, { onDelete: "cascade" }),
    createdAt: ts("created_at").notNull(),
  },
  (t) => [index("note_generation_attempt_user_created_idx").on(t.userId, t.createdAt)],
);
