import { join } from "node:path";
import { createLocalObjectStore } from "./local";
import { createMemoryObjectStore } from "./memory";
import { createNeonObjectStore, neonConfigFromEnv, neonEnvPresent } from "./neon";
import { ObjectStoreNotConfiguredError, type ObjectStore } from "./types";

export { materialKey, ObjectStoreNotConfiguredError, type ObjectStore } from "./types";
export { createMemoryObjectStore } from "./memory";
export { createLocalObjectStore } from "./local";
export { createNeonObjectStore, neonConfigFromEnv, NEON_ENV, DEFAULT_BUCKET } from "./neon";

export type StorageDriver = "neon" | "local" | "memory";

export interface StorageEnv {
  /** Optional explicit choice: `neon`, `local` or `memory`. */
  STORAGE_DRIVER?: string | undefined;
  /** Local driver directory. Default `<cwd>/.data/uploads` (gitignored). */
  STORAGE_LOCAL_DIR?: string | undefined;
  NODE_ENV?: string | undefined;
  [name: string]: string | undefined;
}

/**
 * The one place that decides where files go.
 *
 * - `STORAGE_DRIVER` set: use that driver. `neon` without its variables throws `ObjectStoreNotConfiguredError`.
 * - Unset, and the Neon variables (AWS_ACCESS_KEY_ID, AWS_SECRET_ACCESS_KEY, AWS_ENDPOINT_URL_S3, AWS_REGION) all present: Neon.
 * - Unset otherwise: the local filesystem, except in production, where a disk is not durable storage and uploads
 *   fail with a "not configured" error until Neon (or an explicit `STORAGE_DRIVER=local`) is set.
 */
export function createObjectStore(env: StorageEnv): ObjectStore {
  const requested = env.STORAGE_DRIVER === undefined || env.STORAGE_DRIVER === "" ? undefined : env.STORAGE_DRIVER;
  const localDir = env.STORAGE_LOCAL_DIR !== undefined && env.STORAGE_LOCAL_DIR !== "" ? env.STORAGE_LOCAL_DIR : join(process.cwd(), ".data", "uploads");
  switch (requested) {
    case "neon":
      return createNeonObjectStore(neonConfigFromEnv(env));
    case "local":
      return createLocalObjectStore(localDir);
    case "memory":
      return createMemoryObjectStore();
    case undefined:
      if (neonEnvPresent(env)) return createNeonObjectStore(neonConfigFromEnv(env));
      if (env.NODE_ENV === "production") {
        throw new ObjectStoreNotConfiguredError("any", "set the Neon storage variables (or STORAGE_DRIVER=local to accept a local disk)");
      }
      return createLocalObjectStore(localDir);
    default:
      throw new ObjectStoreNotConfiguredError("any", `unknown STORAGE_DRIVER "${requested}" (use neon, local or memory)`);
  }
}
