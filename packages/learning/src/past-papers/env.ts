import type { MathChecker } from "@tutorio/core";
import type { Db } from "@tutorio/db";
import { curriculumLoader, type Env, type RunBuffer } from "../env";
import type { JobContext } from "../jobs/runner";
import type { TelemetryErrorHandler } from "../run-telemetry";
import type { CodeRunner } from "../sandbox";
import type { LlmGateway } from "../types";

export const JOB_EXTRACT_PAPER = "past_paper.extract";

export interface PastPaperOptions {
  db: Db;
  gateway: LlmGateway;
  now: () => Date;
  jobs: Pick<JobContext, "enqueue">;
  runs?: RunBuffer;
  onTelemetryError?: TelemetryErrorHandler;
  newId?: () => string;
  /** Runs a student's program when a code item is graded; without one, code answers are recorded as ungraded. */
  codeRunner?: CodeRunner | null;
  mathChecker?: MathChecker | null;
}

/** The environment past-paper work runs in. Calls are budgeted per piece of work (a paper, an answer), not per session. */
export function paperEnv(opts: PastPaperOptions): Env {
  const courses = curriculumLoader(opts.db, opts.now);
  return {
    db: opts.db,
    gateway: opts.gateway,
    now: opts.now,
    newId: opts.newId ?? (() => crypto.randomUUID()),
    maxLlmCalls: Number.MAX_SAFE_INTEGER,
    runs: opts.runs,
    defaultSlug: undefined,
    curriculum: courses.load,
    forgetCurriculum: courses.forget,
    codeRunner: opts.codeRunner ?? null,
    mathChecker: opts.mathChecker ?? null,
    onGenerationStats: undefined,
    onTelemetryError: opts.onTelemetryError,
  };
}
