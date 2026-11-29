import { sql } from "drizzle-orm";
import { boolean, check, index, integer, jsonb, pgTable, text, timestamp, uniqueIndex } from "drizzle-orm/pg-core";
import { attempt, concept, outcomeEnum, question, user } from "../schema";

const ts = (name: string) => timestamp(name, { withTimezone: true, mode: "date" });

export const attemptRegrade = pgTable(
  "attempt_regrade",
  {
    id: text("id").primaryKey(),
    attemptId: text("attempt_id").notNull().references(() => attempt.id, { onDelete: "cascade" }),
    userId: text("user_id").notNull().references(() => user.id, { onDelete: "cascade" }),
    questionId: text("question_id").notNull().references(() => question.id, { onDelete: "cascade" }),
    keyVersion: integer("key_version").notNull(),
    fromOutcome: outcomeEnum("from_outcome").notNull(),
    toOutcome: outcomeEnum("to_outcome"),
    reason: text("reason").notNull(),
    createdAt: ts("created_at").notNull().defaultNow(),
  },
  (t) => [
    check("attempt_regrade_reason_check", sql`${t.reason} in ('key_changed', 'retired')`),
    index("attempt_regrade_question_version_idx").on(t.questionId, t.keyVersion),
  ],
);

export const questionRegradeState = pgTable("question_regrade_state", {
  questionId: text("question_id").primaryKey().references(() => question.id, { onDelete: "cascade" }),
  regradedVersion: integer("regraded_version").notNull().default(0),
  voided: boolean("voided").notNull().default(false),
  updatedAt: ts("updated_at").notNull().defaultNow(),
});

export interface StudentNoticePayload {
  question: string;
  changed: boolean;
  concepts: { name: string; from: string; to: string }[];
  _version?: number | string;
}

export const studentNotice = pgTable(
  "student_notice",
  {
    id: text("id").primaryKey(),
    userId: text("user_id").notNull().references(() => user.id, { onDelete: "cascade" }),
    kind: text("kind").notNull(),
    questionId: text("question_id").references(() => question.id, { onDelete: "set null" }),
    conceptId: text("concept_id").references(() => concept.id, { onDelete: "set null" }),
    payload: jsonb("payload").$type<StudentNoticePayload>().notNull(),
    createdAt: ts("created_at").notNull().defaultNow(),
    readAt: ts("read_at"),
  },
  (t) => [
    check("student_notice_kind_check", sql`${t.kind} in ('key_corrected', 'question_retired')`),
    uniqueIndex("student_notice_user_question_uq").on(t.userId, t.questionId),
    index("student_notice_user_read_created_idx").on(t.userId, t.readAt, t.createdAt),
  ],
);
