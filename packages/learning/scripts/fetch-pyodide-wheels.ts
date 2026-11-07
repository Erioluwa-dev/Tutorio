// Fetches the SymPy and mpmath wheels the maths checker needs (T-011) into vendor/pyodide/, pinned to the
// installed Pyodide release and verified against its sha256 hashes. Runs on `bun install` (postinstall).
//
// It never fails the install: without the wheels the maths checker is off and grading falls back to exact match.
// Pass --strict (CI, deploy builds) to exit non-zero instead, so a missing checker is caught before release.
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { PYODIDE_VERSION, WHEELS, wheelUrl } from "../src/pyodide-wheels";

const strict = process.argv.includes("--strict");
const here = dirname(fileURLToPath(import.meta.url));
const dir = join(here, "..", "vendor", "pyodide");

const sha256 = (bytes: Uint8Array): string => createHash("sha256").update(bytes).digest("hex");

function installedPyodideVersion(): string | null {
  try {
    const req = createRequire(join(here, "..", "package.json"));
    const pkg = JSON.parse(readFileSync(req.resolve("pyodide/package.json"), "utf8")) as { version?: string };
    return pkg.version ?? null;
  } catch {
    return null;
  }
}

async function fetchWheel(file: string, expected: string): Promise<string | null> {
  const target = join(dir, file);
  if (existsSync(target) && sha256(readFileSync(target)) === expected) return null;
  const url = wheelUrl(file);
  const res = await fetch(url);
  if (!res.ok) return `${file}: HTTP ${String(res.status)} from ${url}`;
  const bytes = new Uint8Array(await res.arrayBuffer());
  const actual = sha256(bytes);
  if (actual !== expected) return `${file}: sha256 mismatch (got ${actual})`;
  const tmp = `${target}.tmp`;
  writeFileSync(tmp, bytes);
  renameSync(tmp, target);
  return null;
}

async function main(): Promise<number> {
  const installed = installedPyodideVersion();
  if (installed !== null && installed !== PYODIDE_VERSION) {
    console.warn(
      `[pyodide-wheels] pyodide ${installed} is installed but the wheel list is for ${PYODIDE_VERSION}; ` +
        "update src/pyodide-wheels.ts from that release's pyodide-lock.json.",
    );
    return strict ? 1 : 0;
  }
  mkdirSync(dir, { recursive: true });
  const problems: string[] = [];
  for (const w of WHEELS) {
    try {
      const problem = await fetchWheel(w.file, w.sha256);
      if (problem !== null) problems.push(problem);
    } catch (e) {
      problems.push(`${w.file}: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
  if (problems.length === 0) return 0;
  console.warn(`[pyodide-wheels] maths checker disabled until the wheels are fetched:\n  ${problems.join("\n  ")}`);
  return strict ? 1 : 0;
}

process.exit(await main());
