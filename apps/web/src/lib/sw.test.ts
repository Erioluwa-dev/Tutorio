import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import path from "node:path";
import vm from "node:vm";

// P-003: public/sw.js runs in a service-worker global. Load it in node:vm with stubbed caches and fetch and drive its events.

const ORIGIN = "https://tutorio.test";
const SOURCE = readFileSync(path.join(import.meta.dir, "../../public/sw.js"), "utf8");

interface FakeResponse {
  ok: boolean;
  status: number;
  redirected: boolean;
  type: string;
  body: string;
  clone(): FakeResponse;
}

function res(body: string, over: Partial<FakeResponse> = {}): FakeResponse {
  const r: FakeResponse = { ok: true, status: 200, redirected: false, type: "basic", body, clone: () => r, ...over };
  return r;
}

interface FakeRequest {
  url: string;
  method: string;
  mode: string;
  headers: { get(name: string): string | null };
}

function req(pathname: string, over: { method?: string; mode?: string; headers?: Record<string, string> } = {}): FakeRequest {
  const h = over.headers ?? {};
  return {
    url: new URL(pathname, ORIGIN).href,
    method: over.method ?? "GET",
    mode: over.mode ?? "navigate",
    headers: { get: (n: string) => h[n.toLowerCase()] ?? null },
  };
}

type Handler = (event: Record<string, unknown>) => void;

function world(network: (url: string) => FakeResponse | Error) {
  const stores = new Map<string, Map<string, FakeResponse>>();
  const keyOf = (r: FakeRequest | string): string => (typeof r === "string" ? new URL(r, ORIGIN).href : r.url);
  const openStore = (name: string) => {
    let s = stores.get(name);
    if (s === undefined) {
      s = new Map();
      stores.set(name, s);
    }
    const store = s;
    return {
      match: (r: FakeRequest | string) => Promise.resolve(store.get(keyOf(r))),
      put: (r: FakeRequest | string, v: FakeResponse) => {
        store.set(keyOf(r), v);
        return Promise.resolve();
      },
      addAll: async (urls: string[]) => {
        for (const u of urls) {
          const v = await doFetch(u);
          store.set(keyOf(u), v);
        }
      },
    };
  };
  const fetched: string[] = [];
  const doFetch = (r: FakeRequest | string): Promise<FakeResponse> => {
    const url = keyOf(r);
    fetched.push(url);
    const out = network(url);
    return out instanceof Error ? Promise.reject(out) : Promise.resolve(out);
  };
  const caches = {
    open: (name: string) => Promise.resolve(openStore(name)),
    keys: () => Promise.resolve([...stores.keys()]),
    delete: (name: string) => Promise.resolve(stores.delete(name)),
    match: (r: FakeRequest | string) => {
      for (const s of stores.values()) {
        const hit = s.get(keyOf(r));
        if (hit !== undefined) return Promise.resolve(hit);
      }
      return Promise.resolve(undefined);
    },
  };
  const handlers = new Map<string, Handler>();
  const self = {
    location: { origin: ORIGIN },
    addEventListener: (type: string, fn: Handler) => handlers.set(type, fn),
    skipWaiting: () => Promise.resolve(),
    clients: { claim: () => Promise.resolve() },
  };
  vm.runInNewContext(SOURCE, { self, caches, fetch: doFetch, URL, Promise });

  async function lifecycle(type: "install" | "activate"): Promise<void> {
    let wait: Promise<unknown> = Promise.resolve();
    handlers.get(type)?.({ waitUntil: (p: Promise<unknown>) => (wait = p) });
    await wait;
  }

  /** Dispatches a fetch event. Returns undefined when the worker leaves the request to the browser. */
  async function dispatch(r: FakeRequest): Promise<FakeResponse | undefined> {
    let answer: Promise<FakeResponse> | undefined;
    handlers.get("fetch")?.({ request: r, respondWith: (p: Promise<FakeResponse>) => (answer = p) });
    return answer === undefined ? undefined : await answer;
  }

  async function message(data: unknown): Promise<void> {
    let wait: Promise<unknown> = Promise.resolve();
    handlers.get("message")?.({ data, waitUntil: (p: Promise<unknown>) => (wait = p) });
    await wait;
  }

  return { stores, fetched, lifecycle, dispatch, message };
}

const online = (url: string) => res("net:" + new URL(url).pathname + new URL(url).search);
const offline = () => new Error("offline");

describe("service worker (P-003)", () => {
  test("install precaches the offline page and the shell", async () => {
    const w = world(online);
    await w.lifecycle("install");
    const all = [...w.stores.values()].flatMap((s) => [...s.keys()]);
    expect(all).toContain(ORIGIN + "/offline");
    expect(all).toContain(ORIGIN + "/manifest.webmanifest");
  });

  test("a saved notes page is cached online and served offline", async () => {
    let net: (u: string) => FakeResponse | Error = online;
    const w = world((u) => net(u));
    await w.lifecycle("install");
    const notes = req("/semester/m1/notes?topic=2");
    expect((await w.dispatch(notes))?.body).toBe("net:/semester/m1/notes?topic=2");
    net = offline;
    expect((await w.dispatch(notes))?.body).toBe("net:/semester/m1/notes?topic=2");
  });

  test("other authenticated pages are never cached; offline they get the offline page", async () => {
    let net: (u: string) => FakeResponse | Error = online;
    const w = world((u) => net(u));
    await w.lifecycle("install");
    await w.dispatch(req("/dashboard"));
    const cached = [...w.stores.values()].flatMap((s) => [...s.keys()]);
    expect(cached).not.toContain(ORIGIN + "/dashboard");
    net = offline;
    expect((await w.dispatch(req("/dashboard")))?.body).toBe("net:/offline");
  });

  test("API calls, non-GET requests, RSC fetches and other origins are left to the browser", async () => {
    const w = world(online);
    expect(await w.dispatch(req("/api/jobs", { mode: "cors" }))).toBeUndefined();
    expect(await w.dispatch(req("/semester/m1/notes", { method: "POST" }))).toBeUndefined();
    expect(await w.dispatch(req("/semester/m1/notes", { mode: "cors", headers: { rsc: "1" } }))).toBeUndefined();
    expect(await w.dispatch({ ...req("/x"), url: "https://elsewhere.test/x" })).toBeUndefined();
  });

  test("a redirected notes response (signed out) is not cached", async () => {
    let net: (u: string) => FakeResponse | Error = (u) => res("sign-in:" + u, { redirected: true });
    const w = world((u) => (u.endsWith("/semester/m1/notes") ? net(u) : online(u)));
    await w.lifecycle("install");
    await w.dispatch(req("/semester/m1/notes"));
    net = offline;
    expect((await w.dispatch(req("/semester/m1/notes")))?.body).toBe("net:/offline");
  });

  test("static build assets are served cache-first", async () => {
    const w = world(online);
    await w.dispatch(req("/_next/static/chunks/a.js", { mode: "no-cors" }));
    const before = w.fetched.length;
    expect((await w.dispatch(req("/_next/static/chunks/a.js", { mode: "no-cors" })))?.body).toBe("net:/_next/static/chunks/a.js");
    expect(w.fetched.length).toBe(before);
  });

  test("a clear-caches message and a new version's activate drop stored caches", async () => {
    const w = world(online);
    await w.lifecycle("install");
    await w.dispatch(req("/semester/m1/notes"));
    w.stores.set("tutorio-notes-old", new Map());
    await w.lifecycle("activate");
    expect([...w.stores.keys()].some((k) => k.endsWith("-old"))).toBe(false);
    await w.message({ type: "clear-caches" });
    expect(w.stores.size).toBe(0);
  });
});
