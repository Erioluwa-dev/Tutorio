import { sql } from "drizzle-orm";
import { bigint, check, index, jsonb, pgEnum, pgTable, text, timestamp } from "drizzle-orm/pg-core";
import type { RunCounts } from "@tutorio/core";
import { user } from "../schema";
import { job } from "./jobs";

const ts = (name: string) => timestamp(name, { withTimezone: true, mode: "date" });

export const jobEventKindEnum = pgEnum("job_event_kind", ["stage", "step", "tool"]);
export const jobEventStateEnum = pgEnum("job_event_state", ["pending", "running", "succeeded", "failed", "paused"]);

/**
 * What a job did, step by step (D-39). Append-only: a step that changes state adds a row, so a reader follows `seq`.
 * Counts and short codes only; no question text, answers, prompts, tool names or arguments (see `assertCountsOnly`).
 * `user_id` repeats the job's owner so reads and the owner check need no join.
 */
export const jobEvent = pgTable(
  "job_event",
  {
    seq: bigint("seq", { mode: "number" }).generatedAlwaysAsIdentity().primaryKey(),
    jobId: text("job_id").notNull().references(() => job.id, { onDelete: "cascade" }),
    userId: text("user_id").notNull().references(() => user.id, { onDelete: "cascade" }),
    runId: text("run_id").notNull(),
    parentId: text("parent_id"),
    kind: jobEventKindEnum("kind").notNull(),
    stage: text("stage").notNull(),
    state: jobEventStateEnum("state").notNull(),
    counts: jsonb("counts").$type<RunCounts>().notNull(),
    startedAt: ts("started_at").notNull(),
    finishedAt: ts("finished_at"),
  },
  (t) => [
    index("job_event_job_seq_idx").on(t.jobId, t.seq),
    check("job_event_stage_ck", sql`${t.stage} ~ '^[A-Za-z0-9_.:-]{1,64}$'`),
    check("job_event_run_ck", sql`${t.runId} ~ '^[A-Za-z0-9_.:-]{1,64}$'`),
    check("job_event_parent_ck", sql`${t.parentId} IS NULL OR ${t.parentId} ~ '^[A-Za-z0-9_.:-]{1,64}$'`),
    // An object of numbers under the four allowed keys; the repo's `assertCountsOnly` is the same rule one layer up.
    check(
      "job_event_counts_ck",
      sql`jsonb_typeof(${t.counts}) = 'object' AND (${t.counts} - 'done' - 'total' - 'passed' - 'failed') = '{}'::jsonb AND NOT jsonb_path_exists(${t.counts}, '$.* ? (@.type() != "number")')`,
    ),
  ],
);
