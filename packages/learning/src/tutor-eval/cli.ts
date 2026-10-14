// Tutor-reply evaluation: runs the tutor cases against the real models.
//   bun run bench:tutor [output dir]
// Needs a provider key in the repo-root .env.local. Uses no database. Free-tier quotas are per minute, so calls are spaced out.
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createDefaultProviders, createGateway, defaultConfig } from "@tutorio/ai";
import { TUTOR_REPLY_CASES } from "./cases";
import { renderTutorReport, runTutorEval } from "./runner";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../../../..");
const providers = createDefaultProviders(process.env);
if (!providers.some((p) => p.available)) throw new Error("No AI provider key found: set GEMINI_API_KEY, OPENROUTER_API_KEY or CLEANAPIS_API_KEY in the repo-root .env.local");

const when = new Date();
const out = process.argv[2] ?? join(repoRoot, "benchmark-results", `tutor-${when.toISOString().replaceAll(":", "-")}`);
const gateway = createGateway({ config: defaultConfig, providers });
const run = await runTutorEval({ gateway, pauseMs: 4_000, onProgress: (line) => { console.log(line); } }, TUTOR_REPLY_CASES);

mkdirSync(out, { recursive: true });
const report = renderTutorReport(run, when);
writeFileSync(join(out, "report.md"), report);
writeFileSync(join(out, "replies.json"), JSON.stringify(run.predictions, null, 2));
console.log(`\n${report}\nwrote ${out}`);
process.exit(run.report.pass ? 0 : 1);
