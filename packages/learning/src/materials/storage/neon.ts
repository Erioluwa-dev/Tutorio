import { EMPTY_PAYLOAD_HASH, presignUrl, sha256Hex, signRequest, type SigV4Credentials } from "./sigv4";
import { assertValidKey, ObjectStoreNotConfiguredError, type ObjectStore } from "./types";

/**
 * Neon Object Storage (S3-compatible, path-style, SigV4), written from `.agents/skills/neon-object-storage/SKILL.md`.
 *
 * NOT CONFIGURED YET and not exercised against a real bucket: the signing is unit-tested against AWS's published
 * SigV4 examples, but nothing here has talked to Neon. It is only selected when its environment exists
 * (see `createObjectStore`), and building it without that environment throws `ObjectStoreNotConfiguredError`.
 * Uses the AWS-standard variables Neon injects when `buckets` is declared in neon.ts, plus the bucket name.
 */
export interface NeonStorageConfig extends SigV4Credentials {
  endpoint: string;
  bucket: string;
}

export const NEON_ENV = {
  accessKeyId: "AWS_ACCESS_KEY_ID",
  secretAccessKey: "AWS_SECRET_ACCESS_KEY",
  endpoint: "AWS_ENDPOINT_URL_S3",
  region: "AWS_REGION",
  bucket: "TUTORIO_UPLOADS_BUCKET",
} as const;

/** The default bucket name; declare `buckets: { materials: {} }` (private) in neon.ts. */
export const DEFAULT_BUCKET = "materials";

export function neonConfigFromEnv(env: Readonly<Record<string, string | undefined>>): NeonStorageConfig {
  const get = (name: string): string | undefined => {
    const value = env[name];
    return value === undefined || value === "" ? undefined : value;
  };
  const missing = [NEON_ENV.accessKeyId, NEON_ENV.secretAccessKey, NEON_ENV.endpoint, NEON_ENV.region].filter((n) => get(n) === undefined);
  const accessKeyId = get(NEON_ENV.accessKeyId);
  const secretAccessKey = get(NEON_ENV.secretAccessKey);
  const endpoint = get(NEON_ENV.endpoint);
  const region = get(NEON_ENV.region);
  if (missing.length > 0 || accessKeyId === undefined || secretAccessKey === undefined || endpoint === undefined || region === undefined) {
    throw new ObjectStoreNotConfiguredError("neon", `missing ${missing.join(", ")}`);
  }
  return { accessKeyId, secretAccessKey, endpoint, region, bucket: get(NEON_ENV.bucket) ?? DEFAULT_BUCKET };
}

/** True when every variable the adapter needs is present. */
export function neonEnvPresent(env: Readonly<Record<string, string | undefined>>): boolean {
  try {
    neonConfigFromEnv(env);
    return true;
  } catch {
    return false;
  }
}

export interface NeonStoreOptions {
  fetch?: typeof fetch;
  now?: () => Date;
}

export function createNeonObjectStore(config: NeonStorageConfig, options: NeonStoreOptions = {}): ObjectStore {
  const doFetch = options.fetch ?? fetch;
  const now = options.now ?? (() => new Date());
  const base = config.endpoint.replace(/\/+$/, "");
  const urlFor = (key: string): URL => {
    assertValidKey(key);
    return new URL(`${base}/${config.bucket}/${key}`);
  };
  const failure = (action: string, status: number): Error => new Error(`Neon object storage ${action} failed (HTTP ${String(status)})`);

  return {
    name: "neon",
    async put(key, bytes, meta) {
      const url = urlFor(key);
      const { headers } = signRequest({
        method: "PUT",
        url,
        headers: { "content-type": meta.contentType },
        payloadHash: sha256Hex(bytes),
        creds: config,
        date: now(),
      });
      const res = await doFetch(url.toString(), { method: "PUT", headers, body: bytes.slice().buffer });
      if (!res.ok) throw failure("put", res.status);
    },
    async get(key) {
      const url = urlFor(key);
      const { headers } = signRequest({ method: "GET", url, payloadHash: EMPTY_PAYLOAD_HASH, creds: config, date: now() });
      const res = await doFetch(url.toString(), { method: "GET", headers });
      if (res.status === 404) return null;
      if (!res.ok) throw failure("get", res.status);
      return new Uint8Array(await res.arrayBuffer());
    },
    async delete(key) {
      const url = urlFor(key);
      const { headers } = signRequest({ method: "DELETE", url, payloadHash: EMPTY_PAYLOAD_HASH, creds: config, date: now() });
      const res = await doFetch(url.toString(), { method: "DELETE", headers });
      if (!res.ok && res.status !== 404) throw failure("delete", res.status);
    },
    signedReadUrl(key, ttlSeconds) {
      // The S3 maximum is 7 days; we never need more than minutes.
      const expiresSeconds = Math.min(Math.max(Math.floor(ttlSeconds), 1), 900);
      return Promise.resolve(presignUrl({ method: "GET", url: urlFor(key), creds: config, date: now(), expiresSeconds }));
    },
  };
}
