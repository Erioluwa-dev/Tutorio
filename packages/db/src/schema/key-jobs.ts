import { sql } from "drizzle-orm";
import { check, date, index, integer, jsonb, pgTable, primaryKey, text, timestamp } from "drizzle-orm/pg-core";
import { materialUpload, module, question, user } from "../schema";
import { pastPaper } from "./past-questions";

/**
 * Background key resolution (E-007, D-33). Evidence itself lives in `question_key_evidence` (E-006); these tables only
 * hold the bookkeeping that bounds how often and how expensively an item is worked on, and which past paper a mark
 * scheme belongs to (D-22). Nothing here carries question, answer or file text.
 */

const ts = (name: string) => timestamp(name, { withTimezone: true, mode: "date" });

/** Per item: runs in the current window, when it last ran and when it may run again. `last_outcome` is a code. */
export const keyJobState = pgTable(
  "key_job_state",
  {
    questionId: text("question_id").primaryKey().references(() => question.id, { onDelete: "cascade" }),
    runs: integer("runs").notNull().default(0),
    lastRunAt: ts("last_run_at"),
    nextEligibleAt: ts("next_eligible_at").notNull().defaultNow(),
    lastOutcome: text("last_outcome"),
  },
  (t) => [index("key_job_state_eligible_idx").on(t.nextEligibleAt), check("key_job_state_runs_nonnegative", sql`${t.runs} >= 0`)],
);

/** Model calls and tokens spent resolving keys, per module and UTC day (D-33). Incremented atomically before each call. */
export const keySpend = pgTable(
  "key_spend",
  {
    moduleId: text("module_id")
      .notNull()
      .references(() => module.id, { onDelete: "cascade" }),
    day: date("day", { mode: "string" }).notNull(),
    calls: integer("calls").notNull().default(0),
    tokens: integer("tokens").notNull().default(0),
  },
  (t) => [primaryKey({ columns: [t.moduleId, t.day] })],
);

export const MARK_SCHEME_LINK_STATUSES = ["pending", "matched", "failed"] as const;
export type MarkSchemeLinkStatus = (typeof MARK_SCHEME_LINK_STATUSES)[number];

/**
 * A mark-scheme upload and the student's own past paper it belongs to (D-22). `unmatched` lists item numbers only
 * (mark-scheme entries that matched no item, or whose answer was dropped), never answers.
 */
export const markSchemeLink = pgTable(
  "mark_scheme_link",
  {
    uploadId: text("upload_id")
      .primaryKey()
      .references(() => materialUpload.id, { onDelete: "cascade" }),
    paperId: text("paper_id")
      .notNull()
      .references(() => pastPaper.id, { onDelete: "cascade" }),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    status: text("status").$type<MarkSchemeLinkStatus>().notNull(),
    matched: integer("matched").notNull().default(0),
    unmatched: jsonb("unmatched").$type<string[]>().notNull().default(sql`'[]'::jsonb`),
    createdAt: ts("created_at").notNull().defaultNow(),
  },
  (t) => [
    index("mark_scheme_link_paper_idx").on(t.paperId),
    check("mark_scheme_link_status", sql`${t.status} IN ('pending', 'matched', 'failed')`),
  ],
);
