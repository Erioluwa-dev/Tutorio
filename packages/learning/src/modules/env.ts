import type { MathChecker } from "@tutorio/core";
import type { Db } from "@tutorio/db";
import { curriculumLoader, type Env, type RunBuffer } from "../env";
import type { GenerationLimits } from "../generation";
import type { TelemetryErrorHandler } from "../run-telemetry";
import type { CodeRunner } from "../sandbox";
import type { LearningService, LlmGateway } from "../types";
import type { JobContext } from "../jobs/runner";

export const JOB_BUILD_MAP = "module.build_map";
export const JOB_GENERATE_CONCEPT = "module.generate_concept";
export const JOB_MAP_CHUNKS = "module.map_chunks";

export interface ModuleServiceOptions {
  db: Db;
  gateway: LlmGateway;
  learning: LearningService;
  jobs: Pick<JobContext, "enqueue">;
  now: () => Date;
  runs?: RunBuffer;
  generation?: Partial<GenerationLimits>;
  /** Sandbox that verifies generated code questions (programming modules); without one they rely on the independent solve. */
  codeRunner?: CodeRunner | null;
  mathChecker?: MathChecker | null;
  onTelemetryError?: TelemetryErrorHandler;
  newId?: () => string;
}

/** The environment the generation pipeline runs in, built from the module service's options. */
export type ModuleEnvOptions = Omit<ModuleServiceOptions, "learning" | "jobs" | "generation">;

export function moduleEnv(opts: ModuleEnvOptions): Env {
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
