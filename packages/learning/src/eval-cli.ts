// Golden evaluation (C-002): runs the recursion evaluator and diagnosis cases against the real models.
//   bun run bench:eval [output dir]
// Needs a provider key in the repo-root .env.local. Uses no database. Free-tier quotas are per minute, so calls are spaced out.
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createDefaultProviders, createGateway, defaultConfig } from "@tutorio/ai";
import { RECURSION_DIAGNOSIS_CASES, RECURSION_EVALUATOR_CASES, recursionCurriculum } from "@tutorio/content";
import { renderEvalReport, runGoldenEval } from "./eval";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
const providers = createDefaultProviders(process.env);
if (!providers.some((p) => p.available)) throw new Error("No AI provider key found: set GEMINI_API_KEY or OPENROUTER_API_KEY in the repo-root .env.local");

const when = new Date();
const out = process.argv[2] ?? join(repoRoot, "benchmark-results", `eval-${when.toISOString().replaceAll(":", "-")}`);
const gateway = createGateway({ config: defaultConfig, providers });
const run = await runGoldenEval({ gateway, pauseMs: 4_000, onProgress: (line) => { console.log(line); } }, recursionCurriculum, RECURSION_EVALUATOR_CASES, RECURSION_DIAGNOSIS_CASES);

mkdirSync(out, { recursive: true });
const report = renderEvalReport(run, when);
writeFileSync(join(out, "report.md"), report);
writeFileSync(join(out, "predictions.json"), JSON.stringify({ evaluator: run.evaluatorPredictions, diagnosis: run.diagnosisPredictions }, null, 2));
console.log(`\n${report}\nwrote ${out}`);
process.exit(run.evaluator.pass && run.diagnosis.pass ? 0 : 1);
