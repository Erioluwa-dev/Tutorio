import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import type { NextConfig } from "next";

// Secrets live in exactly one place: repo-root .env.local (not apps/web/.env).
// Walk up from the Next.js cwd to the workspace root marked by bun.lock, so this
// works whether dev/build/start runs from apps/web or the repo root. Real process
// env always wins: already-set vars are never overwritten.
// Minimal local parser (no dotenv dependency, works on Node and Bun):
// KEY=VALUE lines, first `=` splits, one layer of matching quotes stripped.
// Mirrored in packages/db/src/rootEnv.ts because next.config.ts cannot import
// workspace TS.
function loadEnvFile(full: string): void {
  for (const line of readFileSync(full, "utf8").split(/\r?\n/)) {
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
    if (process.env[key] === undefined) process.env[key] = value;
  }
}

let repoRoot = process.cwd();
while (repoRoot !== path.dirname(repoRoot) && !existsSync(path.join(repoRoot, "bun.lock"))) {
  repoRoot = path.dirname(repoRoot);
}
for (const file of [".env.local", ".env"]) {
  const full = path.join(repoRoot, file);
  if (existsSync(full)) loadEnvFile(full);
}

const config: NextConfig = {
  // The workspace db package ships TypeScript sources.
  transpilePackages: ["@tutorio/db", "@tutorio/core", "@tutorio/ai", "@tutorio/learning"],
  // postgres.js and pglite must stay external to the server bundle.
  serverExternalPackages: ["postgres", "@electric-sql/pglite"],
};

export default config;
