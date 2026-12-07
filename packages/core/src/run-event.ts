/**
 * One step of agent work, shared by the web app (persisted as `job_event` rows) and Dev Mode (D-39). Web events carry
 * counts, never content, as D-19 requires of `job.result`; only Dev Mode events may carry a tool name and arguments.
 */
export type RunEventKind = "stage" | "step" | "tool";
/** `paused`: the step is waiting, not failed (A-009: every provider is out of quota or money; the job resumes by itself). */
export type RunEventState = "pending" | "running" | "succeeded" | "failed" | "paused";

export interface RunCounts {
  done: number;
  total: number;
  passed?: number;
  failed?: number;
}

export interface RunEvent {
  runId: string;
  /** The run this step is nested in; null for a top-level step. */
  parentId: string | null;
  kind: RunEventKind;
  /** A short code such as `write_questions`; the screen turns it into plain language. */
  stage: string;
  state: RunEventState;
  counts: RunCounts;
  startedAt: Date;
  finishedAt: Date | null;
  /** Dev Mode only. Never written to `job_event`. */
  toolName?: string;
  args?: Record<string, unknown>;
}

/** What `job_event` stores: a run event without the Dev Mode fields. */
export type JobEventRow = Omit<RunEvent, "toolName" | "args">;

export const RUN_EVENT_KINDS: readonly RunEventKind[] = ["stage", "step", "tool"];
export const RUN_EVENT_STATES: readonly RunEventState[] = ["pending", "running", "succeeded", "failed", "paused"];

/** Drops the Dev Mode fields by building the row from named fields, so a new optional field cannot leak by spread. */
export function toJobEventRow(event: RunEvent): JobEventRow {
  const { runId, parentId, kind, stage, state, counts, startedAt, finishedAt } = event;
  return { runId, parentId, kind, stage, state, counts: { ...counts }, startedAt, finishedAt };
}

const ROW_KEYS = ["counts", "finishedAt", "kind", "parentId", "runId", "stage", "startedAt", "state"];
const COUNT_KEYS = ["done", "failed", "passed", "total"];
/** Codes and ids only: no spaces or punctuation, so a question or an answer cannot fit. */
const CODE = /^[A-Za-z0-9_.:-]{1,64}$/;

/**
 * The write-side check behind the type: types vanish at runtime, so a caller that casts still cannot store text.
 * Throws on any extra field, any non-code string in a code column, or any count that is not a whole number >= 0.
 */
export function assertCountsOnly(row: JobEventRow): void {
  const keys = Object.keys(row).sort();
  if (keys.join() !== ROW_KEYS.join()) throw new Error("job_event row has fields outside the contract");
  for (const value of [row.runId, row.stage, row.parentId]) {
    if (value !== null && !CODE.test(value)) throw new Error("job_event ids and stages must be short codes, not content");
  }
  if (!RUN_EVENT_KINDS.includes(row.kind) || !RUN_EVENT_STATES.includes(row.state)) throw new Error("job_event kind or state is not allowed");
  for (const [key, value] of Object.entries(row.counts)) {
    if (!COUNT_KEYS.includes(key)) throw new Error("job_event counts hold done, total, passed and failed only");
    if (typeof value !== "number" || !Number.isInteger(value) || value < 0) throw new Error("job_event counts must be whole numbers");
  }
  if (typeof row.counts.done !== "number" || typeof row.counts.total !== "number") throw new Error("job_event counts need done and total");
}
