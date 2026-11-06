import { createDefaultProviders, createGateway, defaultConfig, type Gateway } from "@tutorio/ai";
import { createDb, type Db } from "@tutorio/db";
import {
  createLearningService,
  createMaterialsService,
  createMathChecker,
  createObjectStore,
  createPyodideRunner,
  createRunBuffer,
  createWorkingPhotoService,
  type LearningService,
  type MaterialsService,
  type RunBuffer,
  type WorkingPhotoService,
} from "@tutorio/learning";
import { createAuth, type Auth } from "./auth";

const LEARNING_CURRICULUM = "recursion";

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
    aiParts = { runs, gateway: createGateway({ config: defaultConfig, providers: createDefaultProviders(process.env), onRun: runs.onRun }) };
  }
  return aiParts;
}

let materials: MaterialsService | undefined;

/** Uploaded notes (T-005). Storage is chosen from the environment in one place: `createObjectStore`. */
export function getMaterials(): MaterialsService {
  materials ??= createMaterialsService({
    db: getDb(),
    gateway: getAi().gateway,
    runs: getAi().runs,
    store: createObjectStore(process.env),
    now: () => new Date(),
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
    onEvent: (event) => {
      console.info(JSON.stringify(event));
    },
  });
  return workingPhotos;
}

export function getLearning(): LearningService {
  if (learning === undefined) {
    const { runs, gateway } = getAi();
    const runner = createPyodideRunner();
    learning = createLearningService({
      db: getDb(),
      gateway,
      now: () => new Date(),
      runs,
      curriculumSlug: LEARNING_CURRICULUM,
      // Verifies generated code questions and runs student code; null (solver-only) where Node or Pyodide is missing.
      codeRunner: runner,
      // Equivalent maths answers ("2(x+1)" for "2x+2"); off when the sandbox is unavailable.
      mathChecker: createMathChecker(runner),
    });
  }
  return learning;
}
