import { sql } from "drizzle-orm";
import { bigint, check, type AnyPgColumn, index, integer, pgEnum, pgTable, text, timestamp, uniqueIndex } from "drizzle-orm/pg-core";
import { user } from "../schema";
import { job } from "./jobs";

export const creditEventKindEnum = pgEnum("credit_event_kind", ["hold", "charge", "release"]);

/**
 * The student credit ledger (D-39, A-007): append-only, timestamped, never updated or reset. What is spent in a window
 * is worked out from these rows (`creditWindows` in `@tutorio/core`). A charge or release is paired with its hold by
 * `hold_id`, never by job, so purging a job (which clears `job_id`) cannot unpair them and hand credits back or
 * over-charge. `job_id` is for information only and is cleared, not cascaded, when a job row is deleted.
 */
export const creditEvent = pgTable(
  "credit_event",
  {
    id: bigint("id", { mode: "number" }).generatedAlwaysAsIdentity().primaryKey(),
    userId: text("user_id").notNull().references(() => user.id, { onDelete: "cascade" }),
    jobId: text("job_id").references(() => job.id, { onDelete: "set null" }),
    holdId: bigint("hold_id", { mode: "number" }).references((): AnyPgColumn => creditEvent.id),
    kind: creditEventKindEnum("kind").notNull(),
    credits: integer("credits").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true, mode: "date" }).notNull().defaultNow(),
  },
  (t) => [
    // Every read is "this user's entries since some time".
    index("credit_event_user_created_idx").on(t.userId, t.createdAt),
    index("credit_event_job_idx").on(t.jobId),
    index("credit_event_hold_idx").on(t.holdId),
    // A hold is released at most once, whichever runner instance gets there first.
    uniqueIndex("credit_event_release_once_idx").on(t.holdId).where(sql`${t.kind} = 'release'`),
    check("credit_event_hold_ck", sql`(${t.kind} = 'hold') = (${t.holdId} IS NULL)`),
    check("credit_event_credits_ck", sql`${t.credits} >= 0`),
  ],
);
