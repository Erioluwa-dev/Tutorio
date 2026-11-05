import { afterAll, describe, expect, test } from "bun:test";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createLocalObjectStore } from "./local";
import { createMemoryObjectStore } from "./memory";
import { createNeonObjectStore, neonConfigFromEnv } from "./neon";
import { EMPTY_PAYLOAD_HASH, presignUrl, signRequest } from "./sigv4";
import { createObjectStore } from "./index";
import { materialKey, ObjectStoreNotConfiguredError, type ObjectStore } from "./types";

const bytes = (s: string): Uint8Array => new TextEncoder().encode(s);
/** The message a promise rejects with, or null if it resolves. */
const errorOf = async (p: Promise<unknown>): Promise<string | null> => {
  try {
    await p;
    return null;
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
};
const text = (b: Uint8Array | null): string | null => (b === null ? null : new TextDecoder().decode(b));

function contract(name: string, make: () => Promise<ObjectStore>): void {
  describe(`ObjectStore contract: ${name}`, () => {
    test("put then get returns the same bytes; get of a missing key is null", async () => {
      const store = await make();
      const key = materialKey("alice", "u1");
      expect(await store.get(key)).toBeNull();
      await store.put(key, bytes("hello"), { contentType: "text/plain" });
      expect(text(await store.get(key))).toBe("hello");
    });

    test("put overwrites, delete removes, and deleting twice is fine", async () => {
      const store = await make();
      const key = materialKey("alice", "u2");
      await store.put(key, bytes("one"), { contentType: "text/plain" });
      await store.put(key, bytes("two"), { contentType: "text/plain" });
      expect(text(await store.get(key))).toBe("two");
      await store.delete(key);
      await store.delete(key);
      expect(await store.get(key)).toBeNull();
    });

    test("keys of different students are different objects", async () => {
      const store = await make();
      await store.put(materialKey("alice", "same"), bytes("a"), { contentType: "text/plain" });
      await store.put(materialKey("bob", "same"), bytes("b"), { contentType: "text/plain" });
      expect(text(await store.get(materialKey("alice", "same")))).toBe("a");
      expect(text(await store.get(materialKey("bob", "same")))).toBe("b");
    });

    test("path tricks in a key are rejected", async () => {
      const store = await make();
      for (const key of ["../x", "a/../b", "/abs", "a//b", "a/b/", "", "a b", "a\\b", "a/%2e%2e/b"]) {
        expect(await errorOf(store.put(key, bytes("x"), { contentType: "text/plain" }))).toBe("invalid object key");
        expect(await errorOf(store.get(key))).toBe("invalid object key");
        expect(await errorOf(store.delete(key))).toBe("invalid object key");
      }
    });

    test("stored bytes are a copy, not an alias of the caller's buffer", async () => {
      const store = await make();
      const key = materialKey("alice", "u3");
      const input = bytes("abc");
      await store.put(key, input, { contentType: "text/plain" });
      input[0] = 0;
      expect(text(await store.get(key))).toBe("abc");
    });
  });
}

contract("memory", () => Promise.resolve(createMemoryObjectStore()));

const dirs: string[] = [];
contract("local filesystem", async () => {
  const dir = await mkdtemp(join(tmpdir(), "tutorio-store-"));
  dirs.push(dir);
  return createLocalObjectStore(dir);
});
afterAll(async () => {
  for (const d of dirs) await rm(d, { recursive: true, force: true });
});

describe("local filesystem specifics", () => {
  test("files land under the root, one folder per student, and delete removes the file", async () => {
    const dir = await mkdtemp(join(tmpdir(), "tutorio-store-"));
    dirs.push(dir);
    const store = createLocalObjectStore(dir);
    await store.put(materialKey("alice", "u1"), bytes("x"), { contentType: "text/plain" });
    expect(await readdir(join(dir, "materials", "alice"))).toEqual(["u1"]);
    await store.delete(materialKey("alice", "u1"));
    expect(await readdir(join(dir, "materials", "alice"))).toEqual([]);
  });
});

describe("selection by environment", () => {
  const neonEnv = {
    AWS_ACCESS_KEY_ID: "AKID",
    AWS_SECRET_ACCESS_KEY: "secret",
    AWS_ENDPOINT_URL_S3: "https://storage.example.test",
    AWS_REGION: "us-east-2",
  };

  test("nothing set: local in development", () => {
    expect(createObjectStore({}).name).toBe("local");
  });

  test("the Neon variables select the Neon adapter", () => {
    expect(createObjectStore(neonEnv).name).toBe("neon");
  });

  test("production without any storage configured fails clearly instead of writing to a disk", () => {
    expect(() => createObjectStore({ NODE_ENV: "production" })).toThrow(ObjectStoreNotConfiguredError);
  });

  test("an explicit driver wins; neon without its variables says which are missing, never a value", () => {
    expect(createObjectStore({ STORAGE_DRIVER: "memory", ...neonEnv }).name).toBe("memory");
    expect(createObjectStore({ STORAGE_DRIVER: "local", NODE_ENV: "production" }).name).toBe("local");
    try {
      createObjectStore({ STORAGE_DRIVER: "neon", AWS_ACCESS_KEY_ID: "AKID-should-not-appear" });
      throw new Error("expected a throw");
    } catch (error) {
      expect(error).toBeInstanceOf(ObjectStoreNotConfiguredError);
      const message = (error as Error).message;
      expect(message).toContain("not configured");
      expect(message).toContain("AWS_SECRET_ACCESS_KEY");
      expect(message).not.toContain("AKID-should-not-appear");
    }
  });

  test("an unknown driver is an error", () => {
    expect(() => createObjectStore({ STORAGE_DRIVER: "s3" })).toThrow(ObjectStoreNotConfiguredError);
  });
});

// AWS's documented Signature Version 4 examples (S3 "Examples: Signature Calculations").
describe("SigV4 against AWS's published examples", () => {
  const creds = { accessKeyId: "AKIAIOSFODNN7EXAMPLE", secretAccessKey: "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY", region: "us-east-1" };
  const date = new Date("2013-05-24T00:00:00Z");

  test("GET object with a Range header (header signing)", () => {
    const { headers } = signRequest({
      method: "GET",
      url: new URL("https://examplebucket.s3.amazonaws.com/test.txt"),
      headers: { range: "bytes=0-9" },
      payloadHash: EMPTY_PAYLOAD_HASH,
      creds,
      date,
    });
    expect(headers["authorization"]).toBe(
      "AWS4-HMAC-SHA256 Credential=AKIAIOSFODNN7EXAMPLE/20130524/us-east-1/s3/aws4_request,SignedHeaders=host;range;x-amz-content-sha256;x-amz-date,Signature=f0e8bdb87c964420e857bd35b5d6ed310bd44f0170aba48dd91039c6036bdb41",
    );
  });

  test("presigned GET (query signing)", () => {
    const url = presignUrl({ method: "GET", url: new URL("https://examplebucket.s3.amazonaws.com/test.txt"), creds, date, expiresSeconds: 86400 });
    expect(url).toContain("X-Amz-Signature=aeeed9bbccd4d02ee5c0109b86d86835f995330da4c265957d157751f604d404");
    expect(url).toContain("X-Amz-Expires=86400");
  });
});

describe("Neon adapter (fake network)", () => {
  const config = neonConfigFromEnv({
    AWS_ACCESS_KEY_ID: "AKID",
    AWS_SECRET_ACCESS_KEY: "secret",
    AWS_ENDPOINT_URL_S3: "https://storage.example.test/",
    AWS_REGION: "us-east-2",
  });

  test("uses path-style URLs, signs requests and maps 404 to null", async () => {
    const seen: { url: string; method: string; auth: string | null }[] = [];
    const fake = ((url: string, init: RequestInit) => {
      seen.push({ url, method: init.method ?? "GET", auth: new Headers(init.headers).get("authorization") });
      return Promise.resolve(init.method === "GET" ? new Response(null, { status: 404 }) : new Response(null, { status: 200 }));
    }) as unknown as typeof fetch;
    const store = createNeonObjectStore(config, { fetch: fake, now: () => new Date("2026-01-01T00:00:00Z") });
    const key = materialKey("alice", "u1");
    await store.put(key, bytes("x"), { contentType: "application/pdf" });
    expect(await store.get(key)).toBeNull();
    await store.delete(key);
    expect(seen.map((s) => s.method)).toEqual(["PUT", "GET", "DELETE"]);
    expect(seen[0]?.url).toBe("https://storage.example.test/materials/materials/alice/u1");
    for (const s of seen) expect(s.auth).toStartWith("AWS4-HMAC-SHA256 Credential=AKID/20260101/us-east-2/s3/aws4_request");
  });

  test("errors carry the status, not the response body", async () => {
    const fake = (() => Promise.resolve(new Response("secret-ish body", { status: 403 }))) as unknown as typeof fetch;
    const store = createNeonObjectStore(config, { fetch: fake });
    expect(await errorOf(store.get(materialKey("alice", "u1")))).toBe("Neon object storage get failed (HTTP 403)");
  });

  test("signed read URLs are short-lived (capped at 15 minutes)", async () => {
    const store = createNeonObjectStore(config, { now: () => new Date("2026-01-01T00:00:00Z") });
    const url = await store.signedReadUrl?.(materialKey("alice", "u1"), 86_400);
    expect(url).toContain("X-Amz-Expires=900");
  });
});
