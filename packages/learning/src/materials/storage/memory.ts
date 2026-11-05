import { assertValidKey, type ObjectStore } from "./types";

/** Runs `fn` so that a thrown error becomes a rejected promise, like the async stores. */
function settle<T>(fn: () => T): Promise<T> {
  try {
    return Promise.resolve(fn());
  } catch (error) {
    return Promise.reject(error instanceof Error ? error : new Error(String(error)));
  }
}

/** Tests and previews. Objects vanish with the process. */
export function createMemoryObjectStore(): ObjectStore & { size(): number; keys(): string[] } {
  const objects = new Map<string, Uint8Array>();
  return {
    name: "memory",
    put: (key, bytes) =>
      settle(() => {
        assertValidKey(key);
        objects.set(key, bytes.slice());
      }),
    get: (key) =>
      settle(() => {
        assertValidKey(key);
        return objects.get(key)?.slice() ?? null;
      }),
    delete: (key) =>
      settle(() => {
        assertValidKey(key);
        objects.delete(key);
      }),
    size: () => objects.size,
    keys: () => [...objects.keys()].sort(),
  };
}
