import { sql } from "drizzle-orm";
import { bigint, check, index, integer, pgEnum, pgTable, text, timestamp } from "drizzle-orm/pg-core";
import { user } from "../schema";
import { job } from "./jobs";

export const creditEventKindEnum = pgEnum("credit_event_kind", ["hold", "charge", "release"]);

/**
 * The student credit ledger (D-39, A-007): append-only, timestamped, never updated or reset. What is spent in a window
 * is worked out from these rows (`creditWindows` in `@tutorio/core`). `job_id` is kept as a plain reference that is
 * cleared, not cascaded, when a job row is deleted: a purged job must not hand its credits back.
 */
export const creditEvent = pgTable(
  "credit_event",
  {
    id: bigint("id", { mode: "number" }).generatedAlwaysAsIdentity().primaryKey(),
    userId: text("user_id").notNull().references(() => user.id, { onDelete: "cascade" }),
    jobId: text("job_id").references(() => job.id, { onDelete: "set null" }),
    kind: creditEventKindEnum("kind").notNull(),
    credits: integer("credits").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true, mode: "date" }).notNull().defaultNow(),
  },
  (t) => [
    // Every read is "this user's entries since some time".
    index("credit_event_user_created_idx").on(t.userId, t.createdAt),
    index("credit_event_job_idx").on(t.jobId),
    check("credit_event_credits_ck", sql`${t.credits} >= 0`),
  ],
);
