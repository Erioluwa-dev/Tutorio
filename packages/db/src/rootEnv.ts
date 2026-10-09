import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * Load the repo's single source of truth for local secrets (`<root>/.env.local`,
 * falling back to `<root>/.env`) by walking up from this file to the workspace
 * root marked by `bun.lock`. Real process environment always wins: already-set
 * vars are never overwritten. Safe to call multiple times.
 *
 * Minimal local parser (no dotenv dependency, works on Node and Bun).
 * Mirrored in apps/web/next.config.ts because the Next config cannot import
 * workspace TS.
 */
/** Pure KEY=VALUE parser: first `=` splits, one layer of matching quotes stripped. */
export function parseEnvContent(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (trimmed === "" || trimmed.startsWith("#")) continue;
    const body = trimmed.startsWith("export ") ? trimmed.slice(7).trimStart() : trimmed;
    const eq = body.indexOf("=");
    if (eq <= 0) continue;
    const key = body.slice(0, eq).trim();
    if (key === "" || /\s/.test(key)) continue;
    let value = body.slice(eq + 1).trim();
    if (value.length >= 2 && value.startsWith('"') && value.endsWith('"')) value = value.slice(1, -1);
    else if (value.length >= 2 && value.startsWith("'") && value.endsWith("'")) value = value.slice(1, -1);
    out[key] = value;
  }
  return out;
}

function loadEnvFile(full: string): void {
  const parsed = parseEnvContent(readFileSync(full, "utf8"));
  for (const [key, value] of Object.entries(parsed)) {
    if (process.env[key] === undefined) process.env[key] = value;
  }
}
export function loadRootEnv(): void {
  let dir = dirname(fileURLToPath(import.meta.url));
  while (dir !== dirname(dir) && !existsSync(join(dir, "bun.lock"))) {
    dir = dirname(dir);
  }
  for (const file of [".env.local", ".env"]) {
    const full = join(dir, file);
    if (existsSync(full)) loadEnvFile(full);
  }
}
