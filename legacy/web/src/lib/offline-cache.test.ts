import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import path from "node:path";
import { clearOfflineCaches, savedNotesLinks } from "./offline-cache";

function storage(names: string[]) {
  const left = new Set(names);
  return {
    left,
    keys: () => Promise.resolve([...left]),
    delete: (n: string) => Promise.resolve(left.delete(n)),
  };
}

describe("offline caches (P-003)", () => {
  test("sign-out clears every Tutorio cache and nothing else", async () => {
    const s = storage(["tutorio-shell-v1", "tutorio-notes-v1", "other-app"]);
    const posted: unknown[] = [];
    await clearOfflineCaches(s, { postMessage: (m: unknown) => posted.push(m) });
    expect([...s.left]).toEqual(["other-app"]);
    expect(posted).toEqual([{ type: "clear-caches" }]);
  });

  test("no Cache API (old browser, private mode) is not an error", async () => {
    await clearOfflineCaches(undefined, null);
    expect(true).toBe(true);
  });

  test("saved notes are listed as links with plain labels", () => {
    expect(
      savedNotesLinks(["https://t.test/semester/m1/notes", "https://t.test/semester/m1/notes?topic=3", "https://t.test/dashboard"]),
    ).toEqual([
      { href: "/semester/m1/notes", label: "Summary sheet" },
      { href: "/semester/m1/notes?topic=3", label: "Topic 3 revision sheet" },
    ]);
  });
});

describe("sign-out clears offline caches (P-003)", () => {
  // Both sign-out buttons share the same flow; each must clear the caches before leaving for the sign-in page.
  for (const file of ["../app/(app)/dashboard/sign-out-button.tsx", "../app/(app)/settings/setting-rows.tsx"]) {
    test(file, () => {
      const src = readFileSync(path.join(import.meta.dir, file), "utf8");
      const clear = src.indexOf("await clearOfflineCachesInBrowser()");
      expect(clear).toBeGreaterThan(src.indexOf("authClient.signOut()"));
      expect(clear).toBeLessThan(src.indexOf('router.push("/sign-in")'));
    });
  }
});
