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

// C (E-018) is clang compiled to WebAssembly (about 100 MB) plus a pure-JS WASI shim. Their entry points sit one folder
// below the package root (gen/bundle.js, dist/index.js); a package's `exports` may hide its package.json.
const packageRootOf = (name: string): string => path.dirname(path.dirname(createRequire(import.meta.url).resolve(name)));
const learningRequire = createRequire(path.join(repoRoot, "packages", "learning", "package.json"));
const learningPackageRootOf = (name: string): string => path.dirname(path.dirname(learningRequire.resolve(name)));
const quickjsCore = learningPackageRootOf("quickjs-emscripten-core");
const quickjsRequire = createRequire(learningRequire.resolve("quickjs-emscripten-core"));
const quickjsFfi = path.dirname(path.dirname(quickjsRequire.resolve("@jitl/quickjs-ffi-types")));
const cToolchain = [
  assetGlob(packageRootOf("@yowasp/clang"), "**/*"),
  assetGlob(packageRootOf("@bjorn3/browser_wasi_shim"), "**/*"),
  // Retain the package links used by Node's runtime resolver with Bun workspaces, as for Pyodide.
  "./node_modules/@yowasp/clang/**/*",
  "./node_modules/@bjorn3/browser_wasi_shim/**/*",
];
const quickjsToolchain = [
  assetGlob(quickjsCore, "**/*"),
  assetGlob(quickjsFfi, "**/*"),
  assetGlob(learningPackageRootOf("@jitl/quickjs-wasmfile-release-sync"), "**/*"),
  // Keep Bun's workspace aliases and the core's transitive link for runtime Node resolution.
  "../../packages/learning/node_modules/quickjs-emscripten-core/**/*",
  "../../packages/learning/node_modules/@jitl/quickjs-wasmfile-release-sync/**/*",
  assetGlob(path.dirname(quickjsCore), "@jitl/quickjs-ffi-types/**/*"),
];
// Route keys are globs, so the brackets of a dynamic segment are escaped. Include actual generation, job and grading routes.
const CODE_ROUTES = ["/learn/\\[sessionId\\]", "/courses/new", "/dashboard", "/semester/\\[moduleId\\]", "/semester/\\[moduleId\\]/mock", "/semester/\\[moduleId\\]/mock/\\[mockId\\]", "/api/jobs/tick"];
const PAST_PAPER_PRACTICE_ROUTE = "/semester/\\[moduleId\\]/papers/practice/\\[questionId\\]";

const config: NextConfig = {
  // The workspace db package ships TypeScript sources.
  transpilePackages: ["@tutorio/agent-ui", "@tutorio/db", "@tutorio/core", "@tutorio/ai", "@tutorio/learning"],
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
    // The C toolchain is traced only into the routes that run code: answers are graded and generated questions are
    // verified in the learning session and in course creation (the dashboard also starts courses). A page that starts
    // running code must be added to C_ROUTES; `check:sandbox-package` fails when a route that needs C lacks it.
    ...Object.fromEntries(CODE_ROUTES.map((route) => [route, [...cToolchain, ...quickjsToolchain]])),
    [PAST_PAPER_PRACTICE_ROUTE]: [...cToolchain, ...quickjsToolchain],
  },
  // Uploads (T-005) arrive through a server action; files are capped at 10 MB, plus form overhead.
  experimental: { serverActions: { bodySizeLimit: "11mb" } },
};

export default config;
