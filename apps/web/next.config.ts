import { existsSync } from "node:fs";
import path from "node:path";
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

const config: NextConfig = {
  // The workspace db package ships TypeScript sources.
  transpilePackages: ["@tutorio/db", "@tutorio/core", "@tutorio/ai", "@tutorio/learning"],
  // postgres.js and pglite must stay external to the server bundle.
  serverExternalPackages: ["postgres", "@electric-sql/pglite", "unpdf"],
  // Uploads (T-005) arrive through a server action; files are capped at 10 MB, plus form overhead.
  experimental: { serverActions: { bodySizeLimit: "11mb" } },
};

export default config;
