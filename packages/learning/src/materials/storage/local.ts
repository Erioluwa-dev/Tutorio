import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, resolve, sep } from "node:path";
import { assertValidKey, type ObjectStore } from "./types";

/**
 * Development storage on the local filesystem under `rootDir` (the repo's gitignored `.data/uploads` by default).
 * Not for production: serverless hosts have no durable disk, and there is no signing, so reads go through the app.
 */
export function createLocalObjectStore(rootDir: string): ObjectStore {
  const root = resolve(rootDir);
  const pathFor = (key: string): string => {
    assertValidKey(key);
    const path = resolve(root, key);
    // Belt and braces on top of the key pattern.
    if (!path.startsWith(root + sep)) throw new Error("invalid object key");
    return path;
  };
  return {
    name: "local",
    async put(key, bytes) {
      const path = pathFor(key);
      await mkdir(dirname(path), { recursive: true });
      await writeFile(path, bytes, { mode: 0o600 });
    },
    async get(key) {
      try {
        return new Uint8Array(await readFile(pathFor(key)));
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
        throw error;
      }
    },
    async delete(key) {
      await rm(pathFor(key), { force: true });
    },
  };
}
