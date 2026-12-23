import { describe, expect, test } from "bun:test";
import { Glob } from "bun";
import { readFileSync } from "node:fs";
import { join } from "node:path";

// Next fails the build of a page when a "use server" file exports anything but an async function, and `next build` is not part of the
// unit run. The browser run found acceptTopicAction written as a promise-returning arrow, so this reads the sources for that shape.
describe("use server files", () => {
  test("export only async functions, never a const or let binding", () => {
    const files = [...new Glob("**/*.{ts,tsx}").scanSync({ cwd: import.meta.dir })].filter((f) => !f.endsWith(".test.ts") && !f.endsWith(".test.tsx"));
    const offenders = files.flatMap((f) => {
      const text = readFileSync(join(import.meta.dir, f), "utf8");
      if (!/^["']use server["']/.test(text)) return [];
      return text.split("\n").flatMap((line, i) => (/^export (const|let|var) /.test(line) ? [`${f}:${String(i + 1)}`] : []));
    });
    expect(offenders).toEqual([]);
  });
});
