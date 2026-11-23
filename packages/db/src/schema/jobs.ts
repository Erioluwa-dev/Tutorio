import { sql } from "drizzle-orm";
import { index, integer, jsonb, pgEnum, pgTable, text, timestamp, uniqueIndex } from "drizzle-orm/pg-core";
import { user } from "../schema";

const ts = (name: string) => timestamp(name, { withTimezone: true, mode: "date" });

export const jobStatusEnum = pgEnum("job_status", ["queued", "running", "succeeded", "failed", "cancelled"]);

/**
 * Background work (D-19). A row is claimed with a lease (`FOR UPDATE SKIP LOCKED`), so two runners never take the
 * same job and a runner that dies leaves a job that another reclaims once `locked_until` passes.
 * `last_error` is a code and `result` holds ids and counts: neither ever carries content.
 */
export const job = pgTable(
  "job",
  {
    id: text("id").primaryKey(),
    kind: text("kind").notNull(),
    /** At most one queued or running job per (kind, dedupe_key); null means no deduplication. */
    dedupeKey: text("dedupe_key"),
    payload: jsonb("payload").$type<Record<string, unknown>>().notNull().default(sql`'{}'::jsonb`),
    userId: text("user_id").references(() => user.id, { onDelete: "cascade" }),
    status: jobStatusEnum("status").notNull().default("queued"),
    attempts: integer("attempts").notNull().default(0),
    maxAttempts: integer("max_attempts").notNull().default(3),
    runAfter: ts("run_after").notNull().defaultNow(),
    lockedUntil: ts("locked_until"),
    lastError: text("last_error"),
    result: jsonb("result").$type<Record<string, unknown>>(),
    createdAt: ts("created_at").notNull().defaultNow(),
    updatedAt: ts("updated_at").notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("job_live_dedupe_uq").on(t.kind, t.dedupeKey).where(sql`${t.status} in ('queued', 'running')`),
    index("job_due_idx").on(t.status, t.runAfter),
    index("job_user_idx").on(t.userId, t.createdAt),
  ],
);

/** When each periodic sweep last ran, so only one runner starts it per interval. */
export const jobSweepState = pgTable("job_sweep_state", {
  name: text("name").primaryKey(),
  lastRunAt: ts("last_run_at").notNull(),
});
