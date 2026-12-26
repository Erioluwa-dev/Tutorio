import { after } from "next/server";
import { createDefaultProviders, createGateway, defaultConfig, type Gateway } from "@tutorio/ai";
import { appendJobEvent, createDb, enqueueJob, getUserJob, type Db } from "@tutorio/db";
import {
  createLearningService,
  createMaterialsService,
  createMathChecker,
  createObjectStore,
  type ObjectStore,
  type TelemetryErrorHandler,
  createCodeRunner,
  createJobRunner,
  createCourseJobHandlers,
  createKeyJobHandlers,
  createRegradeJobHandlers,
  createRegradeSweep,
  createMarkSchemeHandler,
  createDropJobHandlers,
  createModuleJobHandlers,
  JOB_DROP_ANALYSE,
  type KeyDeps,
  type RegradeDeps,
  type MaterialKindHandler,
  createModuleService,
  createDropNotesService,
  createCustomModuleService,
  createModuleSheetService,
  type CustomModuleService,
  type DropNotesService,
  type ModuleSheetService,
  createPastPaperJobHandlers,
  createFlashcardJobHandlers,
  createStudyPackJobHandlers,
  createPastPaperService,
  createPastPaperSweep,
  createPastPaperUploadHandler,
  createQuestionPracticeService,
  createAssignmentService,
  createMockService,
  createAssignmentUploadHandler,
  createTimetableHandler,
  type AssignmentService,
  type MockService,
  type PastPaperService,
  type QuestionPracticeService,
  type JobSweep,
  createRunBuffer,
  createWorkingPhotoService,
  type JobHandler,
  type LearningService,
  type MaterialsService,
  type ModuleService,
  type RunBuffer,
  type WorkingPhotoService,
} from "@tutorio/learning";
import { createAuth, type Auth } from "./auth";
import { e2eState, isE2E } from "./e2e-mode";
import type { CourseJobs } from "./learning-actions";
import { jobHandlers, jobSweeps } from "./jobs";
import { materialHandlers } from "./material-handlers";

const LEARNING_CURRICULUM = "recursion";

/** A positive integer from the environment, or `fallback` when unset or not a positive number. */
function positiveInt(name: string, fallback: number): number {
  const n = Number(process.env[name]);
  return Number.isInteger(n) && n > 0 ? n : fallback;
}

function requireEnv(name: string): string {
  const value = process.env[name];
  if (value === undefined || value === "") {
    throw new Error(`Missing required environment variable ${name}. Add it to the repo-root .env.local (see .env.example).`);
  }
  return value;
}

// Lazy so `next build` works without env; created once per process afterwards.
let db: Db | undefined;
let auth: Auth | undefined;

export function getDb(): Db {
  // The browser run-through (Q-005) uses an in-process database set up by instrumentation; see lib/e2e-mode.ts.
  if (isE2E()) return e2eState().db;
  db ??= createDb(requireEnv("DATABASE_URL"));
  return db;
}

export function getAuth(): Auth {
  auth ??= createAuth(getDb(), {
    secret: requireEnv("BETTER_AUTH_SECRET"),
    baseURL: requireEnv("BETTER_AUTH_URL"),
  });
  return auth;
}

let learning: LearningService | undefined;
let aiParts: { runs: RunBuffer; gateway: Gateway } | undefined;

/** One gateway (and its failover state) per process, shared by the learning and materials services. */
function getAi(): { runs: RunBuffer; gateway: Gateway } {
  if (aiParts === undefined) {
    const runs = createRunBuffer();
    const providers = isE2E() ? e2eState().providers : createDefaultProviders(process.env);
    aiParts = { runs, gateway: createGateway({ config: defaultConfig, providers, onRun: runs.onRun }) };
  }
  return aiParts;
}

let materials: MaterialsService | undefined;

/** A lost agent_run row undercounts the call budget and the admin totals, so it is logged (ids only). */
const onTelemetryError: TelemetryErrorHandler = (failure) => {
  console.error(JSON.stringify({ event: "agent_run.insert_failed", ...failure }));
};

/**
 * Picks the object store on first use, so a missing storage configuration (production without Neon variables)
 * fails only the operations that touch storage, not listing or the rest of the materials service.
 */
function lazyObjectStore(): ObjectStore {
  let store: ObjectStore | undefined;
  const get = (): ObjectStore => (store ??= createObjectStore(process.env));
  return {
    get name() {
      return store?.name ?? "lazy";
    },
    put: (key, bytes, meta) => Promise.resolve().then(() => get().put(key, bytes, meta)),
    get: (key) => Promise.resolve().then(() => get().get(key)),
    delete: (key) => Promise.resolve().then(() => get().delete(key)),
  };
}

/** Uploaded notes (T-005). Storage is chosen from the environment in one place: `createObjectStore`. */
export function getMaterials(): MaterialsService {
  materials ??= createMaterialsService({
    db: getDb(),
    gateway: getAi().gateway,
    runs: getAi().runs,
    store: lazyObjectStore(),
    now: () => new Date(),
    onTelemetryError,
    handlers: materialHandlers,
    // A drop that just became ready is analysed in the background (CD-004). The service ignores a failure here.
    onDropReady: async ({ userId, dropId }) => {
      await enqueueJob(getDb(), { kind: JOB_DROP_ANALYSE, dedupeKey: dropId, payload: { dropId }, userId }, new Date());
      kickJobs();
    },
    // Type, size, outcome and timing only; the service never puts content in an event.
    onEvent: (event) => {
      console.info(JSON.stringify(event));
    },
  });
  return materials;
}

let workingPhotos: WorkingPhotoService | undefined;

/** Photos of handwritten working (T-004). Events carry type, size, outcome and timing only. */
export function getWorkingPhotos(): WorkingPhotoService {
  workingPhotos ??= createWorkingPhotoService({
    db: getDb(),
    gateway: getAi().gateway,
    runs: getAi().runs,
    now: () => new Date(),
    onTelemetryError,
    onEvent: (event) => {
      console.info(JSON.stringify(event));
    },
  });
  return workingPhotos;
}

let codeRunner: ReturnType<typeof createCodeRunner> | undefined;

/** Python (Pyodide) and C (clang in WebAssembly), each in its own child process; either may be absent. One per process. */
function getCodeRunner(): ReturnType<typeof createCodeRunner> {
  // C children are capped (default 2) with a queue, so a burst of student runs cannot exhaust memory.
  codeRunner ??= createCodeRunner({
    c: {
      concurrency: positiveInt("C_SANDBOX_CONCURRENCY", 2),
      queueTimeoutMs: positiveInt("C_SANDBOX_QUEUE_TIMEOUT_MS", 20_000),
      compileMs: positiveInt("C_SANDBOX_COMPILE_MS", 10_000),
      runMs: positiveInt("C_SANDBOX_RUN_MS", 3_000),
    },
  });
  return codeRunner;
}

export function getLearning(): LearningService {
  if (learning === undefined) {
    const { runs, gateway } = getAi();
    const runner = getCodeRunner();
    learning = createLearningService({
      db: getDb(),
      gateway,
      now: () => new Date(),
      runs,
      onTelemetryError,
      curriculumSlug: LEARNING_CURRICULUM,
      // Verifies generated code questions and runs student code; null (solver-only) where Node and the runtimes are missing.
      codeRunner: runner,
      // Equivalent maths answers ("2(x+1)" for "2x+2"); off when the sandbox is unavailable.
      mathChecker: createMathChecker(runner),
    });
  }
  return learning;
}

let modules: { service: ModuleService; jobs: Record<string, JobHandler> } | undefined;

/** Module concept maps and module courses (E-004), with the handlers of the jobs they enqueue. */
function getModuleParts(): { service: ModuleService; jobs: Record<string, JobHandler> } {
  if (modules === undefined) {
    const options = {
      db: getDb(),
      gateway: getAi().gateway,
      learning: getLearning(),
      jobs: { enqueue: (input: Parameters<typeof enqueueJob>[1]) => enqueueJob(getDb(), input, new Date()) },
      now: () => new Date(),
      runs: getAi().runs,
      onTelemetryError,
      codeRunner: getCodeRunner(),
      mathChecker: createMathChecker(getCodeRunner()),
    };
    modules = { service: createModuleService(options), jobs: createModuleJobHandlers({ ...options, materials: getMaterials() }) };
  }
  return modules;
}

let moduleSheets: ModuleSheetService | undefined;

export function getModuleSheets(): ModuleSheetService {
  moduleSheets ??= createModuleSheetService({ db: getDb(), ...getAi(), now: () => new Date(), onTelemetryError });
  return moduleSheets;
}

export function getModules(): ModuleService {
  return getModuleParts().service;
}

let customModules: CustomModuleService | undefined;

export function getCustomModules(): CustomModuleService {
  customModules ??= createCustomModuleService({ db: getDb(), materials: getMaterials(), now: () => new Date() });
  return customModules;
}

let dropNotes: DropNotesService | undefined;

export function getDropNotes(): DropNotesService {
  dropNotes ??= createDropNotesService({
    db: getDb(),
    gateway: getAi().gateway,
    now: () => new Date(),
    runs: getAi().runs,
    onTelemetryError,
    jobs: { enqueue: (input) => enqueueJob(getDb(), input, new Date()) },
  });
  return dropNotes;
}

let dropJobs: Record<string, JobHandler> | undefined;

/** The `drop.analyse` handler. Built on first use: it needs the module environment, which needs materials, which enqueue it. */
export function getDropJobs(): Record<string, JobHandler> {
  dropJobs ??= createDropJobHandlers({
    db: getDb(),
    gateway: getAi().gateway,
    now: () => new Date(),
    runs: getAi().runs,
    onTelemetryError,
    codeRunner: getCodeRunner(),
    mathChecker: createMathChecker(getCodeRunner()),
  });
  return dropJobs;
}

export function getModuleJobs(): Record<string, JobHandler> {
  return getModuleParts().jobs;
}

let keys: { deps: KeyDeps; jobs: Record<string, JobHandler>; markScheme: MaterialKindHandler } | undefined;

/** Background key resolution and mark-scheme matching (E-007), sharing the gateway and the sandbox. */
function getKeyParts(): { deps: KeyDeps; jobs: Record<string, JobHandler>; markScheme: MaterialKindHandler } {
  if (keys === undefined) {
    const deps: KeyDeps = {
      db: getDb(),
      gateway: getAi().gateway,
      now: () => new Date(),
      jobs: { enqueue: (input) => enqueueJob(getDb(), input, new Date()) },
      codeRunner: getCodeRunner(),
      runs: getAi().runs,
      onTelemetryError,
    };
    keys = { deps, jobs: createKeyJobHandlers(deps), markScheme: createMarkSchemeHandler(deps) };
  }
  return keys;
}

export const getKeyDeps = (): KeyDeps => getKeyParts().deps;
export const getKeyJobs = (): Record<string, JobHandler> => getKeyParts().jobs;
export const getKeyMarkSchemeHandler = (): MaterialKindHandler => getKeyParts().markScheme;

let regrade: { deps: RegradeDeps; jobs: Record<string, JobHandler>; sweep: JobSweep } | undefined;

function getRegradeParts(): NonNullable<typeof regrade> {
  if (regrade === undefined) {
    const now = () => new Date();
    const runner = getCodeRunner();
    const db = getDb();
    const { gateway, runs } = getAi();
    const deps: RegradeDeps = {
      db,
      env: {
        db, gateway, now, newId: () => crypto.randomUUID(), maxLlmCalls: 100, runs,
        defaultSlug: undefined, curriculum: () => Promise.resolve(null), codeRunner: runner,
        mathChecker: createMathChecker(runner), onGenerationStats: undefined,
        forgetCurriculum: () => undefined, onTelemetryError,
      },
    };
    regrade = { deps, jobs: createRegradeJobHandlers(deps), sweep: createRegradeSweep({ db }) };
  }
  return regrade;
}

export const getRegradeJobs = (): Record<string, JobHandler> => getRegradeParts().jobs;
export const getRegradeSweep = (): JobSweep => getRegradeParts().sweep;

let courseJobHandlers: Record<string, JobHandler> | undefined;

/** The handler of `course.build`, the job that builds a new topic's course while the student follows its steps (D-39). */
export function getCourseJobHandlers(): Record<string, JobHandler> {
  courseJobHandlers ??= createCourseJobHandlers({
    learning: getLearning(),
    appendEvent: async (userId, jobId, event) => {
      await appendJobEvent(getDb(), userId, jobId, event);
    },
    now: () => new Date(),
    newId: () => crypto.randomUUID(),
    onTelemetryError,
  });
  return courseJobHandlers;
}

/** The queue the start-course actions use: enqueue, and read back only the signed-in student's own job. */
export function getCourseJobs(): CourseJobs {
  return {
    enqueue: (input) => enqueueJob(getDb(), input, new Date()),
    get: (userId, jobId) => getUserJob(getDb(), userId, jobId),
  };
}

let jobRunner: ReturnType<typeof createJobRunner> | undefined;

/** Runs due jobs right after the response, so work does not wait for the next cron tick. The cron retries a failure. */
function kickJobs(): void {
  try {
    after(async () => {
      await getJobRunner().tick({ limit: 5, budgetMs: 50_000 });
    });
  } catch {
    // Outside a request scope there is nothing to defer to; the cron picks the job up.
  }
}

/** The background job runner (D-19): hit by the cron route, and kicked right after work is enqueued. */
export function getJobRunner(): ReturnType<typeof createJobRunner> {
  jobRunner ??= createJobRunner({ db: getDb(), now: () => new Date(), handlers: jobHandlers, sweeps: jobSweeps });
  return jobRunner;
}

let pastPapers:
  | { service: PastPaperService; practice: QuestionPracticeService; upload: MaterialKindHandler; jobs: Record<string, JobHandler>; sweep: JobSweep }
  | undefined;

/** Past-paper extraction, review and practice (E-005), with its upload handler, job handler and sweep. */
function getPastPaperParts(): NonNullable<typeof pastPapers> {
  if (pastPapers === undefined) {
    const options = {
      db: getDb(),
      gateway: getAi().gateway,
      jobs: { enqueue: (input: Parameters<typeof enqueueJob>[1]) => enqueueJob(getDb(), input, new Date()) },
      now: () => new Date(),
      runs: getAi().runs,
      onTelemetryError,
      codeRunner: getCodeRunner(),
      mathChecker: createMathChecker(getCodeRunner()),
    };
    pastPapers = {
      service: createPastPaperService(options),
      practice: createQuestionPracticeService(options),
      upload: createPastPaperUploadHandler(options),
      jobs: createPastPaperJobHandlers(options),
      sweep: createPastPaperSweep(options),
    };
  }
  return pastPapers;
}

export const getPastPapers = (): PastPaperService => getPastPaperParts().service;
export const getQuestionPractice = (): QuestionPracticeService => getPastPaperParts().practice;
let mocks: MockService | undefined;
export function getMocks(): MockService {
  mocks ??= createMockService({ db:getDb(), gateway:getAi().gateway, jobs:{enqueue:(input)=>enqueueJob(getDb(),input,new Date())}, now:()=>new Date(), runs:getAi().runs, onTelemetryError, codeRunner:getCodeRunner(), mathChecker:createMathChecker(getCodeRunner()) });
  return mocks;
}
let assignments: AssignmentService | undefined;
export function getAssignments(): AssignmentService {
  assignments ??= createAssignmentService({
    db: getDb(),
    gateway: getAi().gateway,
    jobs: { enqueue: (input) => enqueueJob(getDb(), input, new Date()) },
    now: () => new Date(),
    runs: getAi().runs,
    onTelemetryError,
    codeRunner: getCodeRunner(),
    mathChecker: createMathChecker(getCodeRunner()),
  });
  return assignments;
}
export function getAssignmentUploadHandler(): MaterialKindHandler {
  return createAssignmentUploadHandler({
    db: getDb(),
    gateway: getAi().gateway,
    jobs: { enqueue: (input) => enqueueJob(getDb(), input, new Date()) },
    now: () => new Date(),
    runs: getAi().runs,
    onTelemetryError,
    codeRunner: getCodeRunner(),
    mathChecker: createMathChecker(getCodeRunner()),
  });
}
export function getTimetableHandler(): MaterialKindHandler {
  return createTimetableHandler({ db: getDb(), gateway: getAi().gateway, jobs: { enqueue: (input) => enqueueJob(getDb(), input, new Date()) }, now: () => new Date(), runs: getAi().runs, onTelemetryError });
}
export const getPastPaperUploadHandler = (): MaterialKindHandler => getPastPaperParts().upload;
export const getPastPaperJobs = (): Record<string, JobHandler> => getPastPaperParts().jobs;

let flashcardJobs: Record<string, JobHandler> | undefined;
/** The `flashcards.build` handler (P-005). */
export function getFlashcardJobs(): Record<string, JobHandler> {
  flashcardJobs ??= createFlashcardJobHandlers({ db: getDb(), gateway: getAi().gateway, now: () => new Date(), runs: getAi().runs, onTelemetryError });
  return flashcardJobs;
}

let studyPackJobs: Record<string, JobHandler> | undefined;
/** The `study_pack.build` handler (P-006): notes, a practice quiz and a deck from one upload, under one credit hold. */
export function getStudyPackJobs(): Record<string, JobHandler> {
  studyPackJobs ??= createStudyPackJobHandlers({
    db: getDb(),
    gateway: getAi().gateway,
    now: () => new Date(),
    newId: () => crypto.randomUUID(),
    appendEvent: async (userId, jobId, event) => {
      await appendJobEvent(getDb(), userId, jobId, event);
    },
    buildModuleNotes: async (userId, moduleId) => (await getModuleSheets().buildSheet(userId, moduleId, null)).ok,
    runs: getAi().runs,
    onTelemetryError,
  });
  return studyPackJobs;
}
export const getPastPaperSweep = (): JobSweep => getPastPaperParts().sweep;
