import { describe, expect, test } from "bun:test";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

/**
 * Client bundles must not reach server-only code. A "use client" file that value-imports (even transitively)
 * @tutorio/learning, @tutorio/db, @tutorio/ai or a `node:` module breaks `next dev` (Turbopack cannot bundle
 * `node:async_hooks` for the browser) and could ship server code to users.
 */

const SRC = resolve(import.meta.dir, "..");
const FORBIDDEN = [/^@tutorio\/(learning|db|ai)(\/|$)/, /^node:/, /^server-only$/];
const EXTENSIONS = ["", ".ts", ".tsx", "/index.ts", "/index.tsx"];

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return sourceFiles(path);
    return /\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name) ? [path] : [];
  });
}

/** Module specifiers a file imports or re-exports as values; `import type` and all-`type` specifier lists are skipped. */
export function valueImports(code: string): string[] {
  const found: string[] = [];
  const statement = /^\s*(import|export)\s+(type\s+)?([^;"']*?)\s*from\s*["']([^"']+)["']|^\s*import\s*["']([^"']+)["']/gm;
  for (const match of code.matchAll(statement)) {
    const [, , typeOnly, clause, from, bare] = match;
    if (bare !== undefined) {
      found.push(bare);
      continue;
    }
    if (typeOnly !== undefined || from === undefined) continue;
    const named = /^\{([^}]*)\}$/.exec((clause ?? "").trim());
    if (named?.[1] !== undefined) {
      const specifiers = named[1].split(",").map((s) => s.trim()).filter((s) => s !== "");
      if (specifiers.length > 0 && specifiers.every((s) => s.startsWith("type "))) continue;
    }
    found.push(from);
  }
  return found;
}

function resolveLocal(from: string, specifier: string): string | null {
  const base = specifier.startsWith("@/") ? join(SRC, specifier.slice(2)) : resolve(dirname(from), specifier);
  for (const ext of EXTENSIONS) {
    const candidate = base + ext;
    if (existsSync(candidate) && statSync(candidate).isFile()) return candidate;
  }
  return null;
}

/** The import chain from `entry` to the first forbidden module it reaches, or null. */
function findViolation(entry: string): string[] | null {
  const seen = new Set<string>();
  const walk = (file: string, chain: string[]): string[] | null => {
    if (seen.has(file)) return null;
    seen.add(file);
    const code = readFileSync(file, "utf8");
    // A "use server" module becomes a reference stub in client bundles, so what it imports never ships.
    if (/^\s*["']use server["']/.test(code)) return null;
    for (const specifier of valueImports(code)) {
      if (FORBIDDEN.some((re) => re.test(specifier))) return [...chain, specifier];
      if (!specifier.startsWith("@/") && !specifier.startsWith(".")) continue;
      const next = resolveLocal(file, specifier);
      if (next === null) continue;
      const hit = walk(next, [...chain, next.slice(SRC.length + 1)]);
      if (hit !== null) return hit;
    }
    return null;
  };
  return walk(entry, [entry.slice(SRC.length + 1)]);
}

describe("client bundle guard", () => {
  const clientFiles = sourceFiles(SRC).filter((file) => /^\s*["']use client["']/.test(readFileSync(file, "utf8")));

  test("finds the client components", () => {
    expect(clientFiles.length).toBeGreaterThan(20);
  });

  test("no use-client file value-imports server-only code, directly or transitively", () => {
    const violations = clientFiles.flatMap((file) => {
      const chain = findViolation(file);
      return chain === null ? [] : [chain.join(" -> ")];
    });
    expect(violations).toEqual([]);
  });

  test("valueImports ignores type-only imports", () => {
    const code = `import type { A } from "@tutorio/db";\nimport { type B } from "@tutorio/learning";\nimport { x, type C } from "./x";\nimport "node:fs";`;
    expect(valueImports(code)).toEqual(["./x", "node:fs"]);
  });
});
