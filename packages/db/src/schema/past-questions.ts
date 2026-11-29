import { sql } from "drizzle-orm";
import { boolean, check, index, integer, jsonb, pgEnum, pgTable, real, text, timestamp, uniqueIndex } from "drizzle-orm/pg-core";
import type { MarkingScheme, Rubric } from "@tutorio/core";
import { materialUpload, module, moduleSemesterEnum, question, user } from "../schema";

/**
 * Past-paper and assignment items and the evidence on their keys (E-006, D-10, D-14). Items are ordinary `question`
 * rows in the module's curriculum; these tables hold what only extracted items have, who contributed them, and the
 * append-only evidence that `resolveKey` turns into a key status.
 */

const ts = (name: string) => timestamp(name, { withTimezone: true, mode: "date" });
const createdAt = () => ts("created_at").notNull().defaultNow();

// Values mirror the string unions in @tutorio/core (key-status.ts).
export const pastItemTypeEnum = pgEnum("past_item_type", ["mcq", "exact_value", "calculation", "short_answer", "essay", "code"]);
export const keyClassEnum = pgEnum("key_class", ["computable", "code", "closed", "open"]);
export const pastPaperStatusEnum = pgEnum("past_paper_status", ["awaiting_map", "extracting", "review", "confirmed", "failed"]);
export const keyEvidenceSourceEnum = pgEnum("key_evidence_source", ["mark_scheme", "tool", "solve", "ai_review", "ai_marking_points", "human"]);
export const keyEvidenceVerdictEnum = pgEnum("key_evidence_verdict", ["proposes", "approves", "rejects", "unsure", "verify", "dispute"]);

/** One uploaded past paper: its metadata and extraction status. */
export const pastPaper = pgTable(
  "past_paper",
  {
    id: text("id").primaryKey(),
    uploadId: text("upload_id").notNull().unique().references(() => materialUpload.id, { onDelete: "cascade" }),
    userId: text("user_id").notNull().references(() => user.id, { onDelete: "cascade" }),
    moduleId: text("module_id").notNull().references(() => module.id, { onDelete: "cascade" }),
    year: integer("year"),
    session: text("session"),
    semester: moduleSemesterEnum("semester"),
    label: text("label"),
    status: pastPaperStatusEnum("status").notNull().default("extracting"),
    itemCount: integer("item_count").notNull().default(0),
    shareRequested: boolean("share_requested").notNull().default(false),
    noteCode: text("note_code"),
    createdAt: createdAt(),
    updatedAt: ts("updated_at").notNull().defaultNow(),
    confirmedAt: ts("confirmed_at"),
  },
  (t) => [
    index("past_paper_user_module_idx").on(t.userId, t.moduleId, t.createdAt),
    check("past_paper_year_range", sql`${t.year} IS NULL OR (${t.year} BETWEEN 1990 AND 2100)`),
    check("past_paper_session_len", sql`${t.session} IS NULL OR char_length(${t.session}) <= 20`),
    check("past_paper_label_len", sql`${t.label} IS NULL OR char_length(${t.label}) <= 80`),
  ],
);

/** A passage or preamble shared by several sub-parts, stored once. */
export const questionStem = pgTable(
  "question_stem",
  {
    id: text("id").primaryKey(),
    moduleId: text("module_id").notNull().references(() => module.id, { onDelete: "cascade" }),
    text: text("text").notNull(),
    createdAt: createdAt(),
  },
  (t) => [check("question_stem_text_len", sql`char_length(${t.text}) <= 8000`)],
);

/** What an extracted item has beyond its `question` row. */
export const pastQuestion = pgTable(
  "past_question",
  {
    questionId: text("question_id").primaryKey().references(() => question.id, { onDelete: "cascade" }),
    moduleId: text("module_id").notNull().references(() => module.id, { onDelete: "cascade" }),
    sourceKind: text("source_kind").notNull(),
    itemType: pastItemTypeEnum("item_type").notNull(),
    keyClass: keyClassEnum("key_class").notNull(),
    number: text("number").notNull(),
    parentNumber: text("parent_number"),
    stemId: text("stem_id").references(() => questionStem.id, { onDelete: "set null" }),
    marks: real("marks"),
    year: integer("year"),
    session: text("session"),
    paperLabel: text("paper_label"),
    fingerprint: text("fingerprint").notNull(),
    simhash: text("simhash").notNull(),
    numberTokens: text("number_tokens").notNull(),
    needsDiagram: boolean("needs_diagram").notNull().default(false),
    diagramNote: text("diagram_note"),
    diagramPage: integer("diagram_page"),
    needsTag: boolean("needs_tag").notNull().default(false),
    /** A merged-away row with attempts (D-21): hidden, and its key follows the surviving row's evidence. */
    aliasOf: text("alias_of").references(() => question.id, { onDelete: "set null" }),
    /** A reviewer verified it from a mark scheme they hold, so it stays shared when contributors withdraw. */
    pinnedShared: boolean("pinned_shared").notNull().default(false),
    confirmedAt: ts("confirmed_at"),
    scrubbedAt: ts("scrubbed_at"),
    createdAt: createdAt(),
    updatedAt: ts("updated_at").notNull().defaultNow(),
  },
  (t) => [
    index("past_question_module_fingerprint_idx").on(t.moduleId, t.fingerprint),
    index("past_question_module_confirmed_idx").on(t.moduleId, t.confirmedAt),
    check("past_question_source_kind", sql`${t.sourceKind} IN ('past_paper', 'assignment')`),
    check("past_question_marks_positive", sql`${t.marks} IS NULL OR ${t.marks} > 0`),
  ],
);

/** A student's claim on an item: they uploaded a paper containing it. Visibility and sharing are decided from these rows. */
export const pastQuestionContribution = pgTable(
  "past_question_contribution",
  {
    id: text("id").primaryKey(),
    questionId: text("question_id").notNull().references(() => question.id, { onDelete: "cascade" }),
    userId: text("user_id").notNull().references(() => user.id, { onDelete: "cascade" }),
    paperId: text("paper_id").references(() => pastPaper.id, { onDelete: "set null" }),
    uploadId: text("upload_id").references(() => materialUpload.id, { onDelete: "set null" }),
    number: text("number").notNull(),
    sharedAt: ts("shared_at"),
    withdrawnAt: ts("withdrawn_at"),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex("past_question_contribution_question_user_uq").on(t.questionId, t.userId),
    index("past_question_contribution_user_idx").on(t.userId, t.questionId),
    index("past_question_contribution_active_idx").on(t.questionId).where(sql`${t.withdrawnAt} IS NULL`),
  ],
);

/**
 * Evidence about a question's key (C-4). Append-only: a row is never updated except to set `withdrawn_at`.
 * `note` is a reviewer's or AI reviewer's reason, never student text. Student reports are not copied here.
 */
export const questionKeyEvidence = pgTable(
  "question_key_evidence",
  {
    id: text("id").primaryKey(),
    questionId: text("question_id").notNull().references(() => question.id, { onDelete: "cascade" }),
    /** The question's key version when the row was written. */
    keyVersion: integer("key_version").notNull(),
    source: keyEvidenceSourceEnum("source").notNull(),
    verdict: keyEvidenceVerdictEnum("verdict").notNull(),
    answer: text("answer"),
    marking: jsonb("marking").$type<MarkingScheme>(),
    /** Original legacy key, kept privately on the first verification in an override cycle. */
    legacyBaseline: jsonb("legacy_baseline").$type<{ expectedAnswer: string | null; rubric: Rubric | null }>(),
    /** `canonicalKey` of the key a review is about. */
    targetKey: text("target_key"),
    provider: text("provider"),
    model: text("model"),
    traceId: text("trace_id"),
    actorId: text("actor_id").references(() => user.id, { onDelete: "set null" }),
    actorRole: text("actor_role"),
    uploadId: text("upload_id").references(() => materialUpload.id, { onDelete: "set null" }),
    note: text("note"),
    confidence: real("confidence"),
    createdAt: createdAt(),
    withdrawnAt: ts("withdrawn_at"),
  },
  (t) => [
    index("question_key_evidence_question_idx").on(t.questionId, t.createdAt),
    index("question_key_evidence_upload_idx").on(t.uploadId),
    check("question_key_evidence_answer_len", sql`${t.answer} IS NULL OR char_length(${t.answer}) <= 2000`),
    check("question_key_evidence_note_len", sql`${t.note} IS NULL OR char_length(${t.note}) <= 1000`),
    check("question_key_evidence_actor_role", sql`${t.actorRole} IS NULL OR ${t.actorRole} IN ('admin', 'teacher')`),
  ],
);
