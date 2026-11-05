/**
 * Where uploaded files live. Every implementation is private: there is no public URL for any object.
 * Keys are chosen by the caller (`materialKey`) and are never derived from a client file name.
 */
export interface ObjectStore {
  /** Short label for logs and errors (`memory`, `local`, `neon`). Never a credential. */
  readonly name: string;
  put(key: string, bytes: Uint8Array, meta: { contentType: string }): Promise<void>;
  /** Null when the object does not exist. */
  get(key: string): Promise<Uint8Array | null>;
  /** Idempotent: deleting a missing object is not an error. */
  delete(key: string): Promise<void>;
  /**
   * A short-lived read URL signed for this one object, for stores that can sign (S3-compatible ones).
   * Absent where the store cannot; the app then streams the bytes itself through an owner-checked route.
   * A caller must have checked ownership before asking for one.
   */
  signedReadUrl?(key: string, ttlSeconds: number): Promise<string>;
}

/** Thrown by an adapter whose environment is incomplete. The message names the variables, never their values. */
export class ObjectStoreNotConfiguredError extends Error {
  constructor(store: string, detail: string) {
    super(`Object storage "${store}" is not configured: ${detail}`);
    this.name = "ObjectStoreNotConfiguredError";
  }
}

/** Only these characters can appear in a key, and `..` or empty segments cannot. Keeps every implementation away from path tricks. */
const KEY_PATTERN = /^[A-Za-z0-9_-]+(\/[A-Za-z0-9_-]+)*$/;

export function assertValidKey(key: string): void {
  if (key.length > 300 || !KEY_PATTERN.test(key)) throw new Error("invalid object key");
}

/** `materials/<userId>/<uploadId>`: one folder per student. */
export function materialKey(userId: string, uploadId: string): string {
  const key = `materials/${userId}/${uploadId}`;
  assertValidKey(key);
  return key;
}
