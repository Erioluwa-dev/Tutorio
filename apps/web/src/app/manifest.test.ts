import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import manifest from "./manifest";

const PUBLIC = path.join(import.meta.dir, "../../public");

/** Width and height from a PNG's IHDR chunk. */
function pngSize(file: string): { w: number; h: number } {
  const b = readFileSync(file);
  expect(b.subarray(1, 4).toString("latin1")).toBe("PNG");
  return { w: b.readUInt32BE(16), h: b.readUInt32BE(20) };
}

describe("web app manifest (P-003)", () => {
  const m = manifest();

  test("installs as a standalone app that opens on the dashboard", () => {
    expect(m.name).toBe("Tutorio");
    expect(m.display).toBe("standalone");
    expect(m.start_url).toBe("/dashboard");
  });

  test("ships 192 and 512 icons plus a maskable one, and every file exists at its stated size", () => {
    const icons = m.icons ?? [];
    const sizes = icons.map((i) => i.sizes);
    expect(sizes).toContain("192x192");
    expect(sizes).toContain("512x512");
    expect(icons.some((i) => i.purpose === "maskable")).toBe(true);
    for (const icon of icons) {
      const file = path.join(PUBLIC, icon.src);
      expect(existsSync(file)).toBe(true);
      const { w, h } = pngSize(file);
      expect(`${String(w)}x${String(h)}`).toBe(icon.sizes ?? "");
    }
  });

  test("the service worker sits at the site root so it controls every page", () => {
    expect(existsSync(path.join(PUBLIC, "sw.js"))).toBe(true);
    expect(existsSync(path.join(PUBLIC, "icons/apple-touch-icon.png"))).toBe(true);
  });
});
