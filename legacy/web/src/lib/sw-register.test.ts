import { describe, expect, test } from "bun:test";
import { registerServiceWorker } from "./sw-register";

function nav() {
  const calls: { url: string; scope: string }[] = [];
  return {
    calls,
    serviceWorker: {
      register: (url: string, opts: { scope: string }) => {
        calls.push({ url, scope: opts.scope });
        return Promise.resolve({});
      },
    },
  };
}

describe("service worker registration (P-003)", () => {
  test("registers /sw.js at the root scope in production", async () => {
    const n = nav();
    expect(await registerServiceWorker(n, "production")).toBe(true);
    expect(n.calls).toEqual([{ url: "/sw.js", scope: "/" }]);
  });

  test("skips development (stale caches would hide edits) and browsers without service workers", async () => {
    const n = nav();
    expect(await registerServiceWorker(n, "development")).toBe(false);
    expect(n.calls).toEqual([]);
    expect(await registerServiceWorker({}, "production")).toBe(false);
  });

  test("a failed registration is reported, not thrown", async () => {
    const failing = { serviceWorker: { register: () => Promise.reject(new Error("blocked")) } };
    expect(await registerServiceWorker(failing, "production")).toBe(false);
  });
});
