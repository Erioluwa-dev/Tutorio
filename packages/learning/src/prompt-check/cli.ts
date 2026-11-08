// Prompt check: runs one representative prompt for every runtime role against every configured target of its tier,
// validates each reply against the role's schema and the product's own deterministic rules, and records the result.
//   bun run check:prompts                 real providers (needs keys in the repo-root .env.local); skips unkeyed targets
//   bun run check:prompts --fake          dry run against the in-process fake provider (no keys, proves the harness)
//   bun run check:prompts --only hint-1   limit to case ids (repeat the flag); --pause 3000 spaces real calls; --out DIR
// Exits 1 when any run fails; skipped runs (no key, placeholder model id) do not fail it but are listed.
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createDefaultProviders, defaultConfig } from "@tutorio/ai";
import { createFakeProviders } from "../fake-ai";
import { oracleReplies } from "./fake-replies";
import { renderPromptReport, runPromptCheck } from "./run";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../../../..");
const args = process.argv.slice(2);
const flag = (name: string): string | undefined => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
};
const fake = args.includes("--fake");
const only = args.flatMap((a, i) => (a === "--only" ? [args[i + 1] ?? ""] : []));
const when = new Date();
const providers = fake ? createFakeProviders({ override: oracleReplies }) : createDefaultProviders(process.env);
if (!fake && !providers.some((p) => p.available)) {
  throw new Error("No provider key is set: add GEMINI_API_KEY, OPENROUTER_API_KEY or CLEANAPIS_API_KEY to the repo-root .env.local, or pass --fake for a dry run");
}

const report = await runPromptCheck({
  config: defaultConfig,
  providers,
  mode: fake ? "fake" : "real",
  now: () => when,
  ...(only.length > 0 && { only }),
  pauseMs: Number(flag("--pause") ?? 2_000),
  onProgress: (line) => {
    console.log(line);
  },
});
const out = flag("--out") ?? join(repoRoot, "benchmark-results", `prompts-${fake ? "fake-" : ""}${when.toISOString().replaceAll(":", "-")}`);
mkdirSync(out, { recursive: true });
writeFileSync(join(out, "report.json"), JSON.stringify(report, null, 2));
writeFileSync(join(out, "report.md"), renderPromptReport(report));
console.log(`\n${renderPromptReport(report)}\nwrote ${out}`);
process.exit(report.summary.failed > 0 ? 1 : 0);
