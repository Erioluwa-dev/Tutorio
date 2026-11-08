import { existsSync } from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { loadEnvConfig } from "@next/env";
import type { NextConfig } from "next";

// Secrets live in exactly one place: repo-root .env.local. Next only reads env files from
// its own project dir, so walk up to the workspace root (marked by bun.lock) and load from there.
// This works whether next runs from apps/web or the repo root; real process env always wins.
let repoRoot = process.cwd();
while (repoRoot !== path.dirname(repoRoot) && !existsSync(path.join(repoRoot, "bun.lock"))) {
  repoRoot = path.dirname(repoRoot);
}
loadEnvConfig(repoRoot, process.env.NODE_ENV !== "production");

// The child-process sandbox loads WASM and wheels from disk, outside the JS module graph.
const appRoot = path.join(repoRoot, "apps", "web");
const pyodideRoot = path.dirname(createRequire(import.meta.url).resolve("pyodide/package.json"));
const assetGlob = (dir: string, suffix: string): string => `${path.relative(appRoot, dir).replaceAll("\\", "/")}/${suffix}`;

const config: NextConfig = {
  // The workspace db package ships TypeScript sources.
  transpilePackages: ["@tutorio/db", "@tutorio/core", "@tutorio/ai", "@tutorio/learning"],
  // A production build swaps the run-through bootstrap (PGlite, fake providers) for a stub, so none of it ships.
  turbopack: process.env.NODE_ENV === "production" ? { resolveAlias: { "@/lib/e2e": "./src/lib/e2e-stub.ts" } } : {},
  // postgres.js and pglite must stay external to the server bundle.
  serverExternalPackages: ["postgres", "@electric-sql/pglite", "unpdf"],
  outputFileTracingRoot: repoRoot,
  outputFileTracingIncludes: {
    "/*": [
      assetGlob(pyodideRoot, "**/*"),
      "../../packages/learning/package.json",
      "../../packages/learning/vendor/pyodide/*.whl",
      // Retain the package links used by Node's runtime resolver with Bun workspaces.
      "./node_modules/pyodide/**/*",
      "./node_modules/@tutorio/learning/package.json",
    ],
  },
  // Uploads (T-005) arrive through a server action; files are capped at 10 MB, plus form overhead.
  experimental: { serverActions: { bodySizeLimit: "11mb" } },
};

export default config;
