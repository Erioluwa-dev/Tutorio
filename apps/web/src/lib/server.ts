import { createDefaultProviders, createGateway, defaultConfig, type Gateway } from "@tutorio/ai";
import { createDb, type Db } from "@tutorio/db";
import {
  createLearningService,
  createMaterialsService,
  createMathChecker,
  createObjectStore,
  type ObjectStore,
  type TelemetryErrorHandler,
  createCodeRunner,
  createRunBuffer,
  createWorkingPhotoService,
  type LearningService,
  type MaterialsService,
  type RunBuffer,
  type WorkingPhotoService,
} from "@tutorio/learning";
import { createAuth, type Auth } from "./auth";
import { e2eState, isE2E } from "./e2e-mode";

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

export function getLearning(): LearningService {
  if (learning === undefined) {
    const { runs, gateway } = getAi();
    // Python (Pyodide) and C (clang in WebAssembly), each in its own child process; either may be absent. C children
    // are capped (default 2) with a queue, so a burst of student runs cannot exhaust memory.
    const runner = createCodeRunner({
      c: {
        concurrency: positiveInt("C_SANDBOX_CONCURRENCY", 2),
        queueTimeoutMs: positiveInt("C_SANDBOX_QUEUE_TIMEOUT_MS", 20_000),
        compileMs: positiveInt("C_SANDBOX_COMPILE_MS", 10_000),
        runMs: positiveInt("C_SANDBOX_RUN_MS", 3_000),
      },
    });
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
