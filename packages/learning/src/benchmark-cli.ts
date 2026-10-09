// Generation benchmark (G-009).
//   bun run bench:generation                  run the golden requests against the real models
//   bun run bench:score <review.csv>          score a filled-in human review
// The run uses an in-process database (never Neon) and needs at least one provider key in the repo-root .env.local.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createDefaultProviders, createGateway, defaultConfig } from "@tutorio/ai";
import { GENERATION_BENCHMARK, GENERATION_EQUIVALENT_PAIRS } from "@tutorio/content";
import { createTestDb } from "@tutorio/db/testing";
import { renderReport, reviewCsv, runGenerationBenchmark, scoreReview, summarize } from "./benchmark";
import { createPyodideRunner } from "./sandbox";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
const [command, arg] = process.argv.slice(2);

if (command === "score") {
  if (arg === undefined) throw new Error("usage: bench:score <path to review.csv>");
  const score = scoreReview(readFileSync(arg, "utf8"));
  console.log(`reviewed ${String(score.reviewed)} keys (${String(score.unreviewed)} not yet reviewed)`);
  console.log(`key accuracy ${(score.keyAccuracy * 100).toFixed(1)}%, unclear questions ${String(score.unclear)}`);
  for (const w of score.wrongKeys) console.log(`  wrong key: ${w.questionId} (${w.verifiedBy}) ${w.notes}`);
  if (score.wrongExecuted > 0) console.log(`  ${String(score.wrongExecuted)} wrong keys were verified by execution: investigate the sandbox comparison`);
  console.log(score.passes ? "PASS" : "FAIL");
  process.exit(score.passes ? 0 : 1);
} else if (command === "run") {
  const providers = createDefaultProviders(process.env);
  if (!providers.some((p) => p.available)) throw new Error("No AI provider key found: set GEMINI_API_KEY or OPENROUTER_API_KEY in the repo-root .env.local");
  const when = new Date();
  const out = arg ?? join(repoRoot, "benchmark-results", when.toISOString().replaceAll(":", "-"));
  const codeRunner = createPyodideRunner();
  console.log(`code execution: ${codeRunner === null ? "unavailable (solver only)" : "available"}`);
  const result = await runGenerationBenchmark(
    { db: await createTestDb(), gateway: createGateway({ config: defaultConfig, providers }), codeRunner },
    GENERATION_BENCHMARK,
    GENERATION_EQUIVALENT_PAIRS,
    (line) => {
      console.log(line);
    },
  );
  mkdirSync(out, { recursive: true });
  const report = renderReport(result, summarize(result), when);
  writeFileSync(join(out, "report.md"), report);
  writeFileSync(join(out, "review.csv"), reviewCsv(result));
  writeFileSync(join(out, "courses.json"), JSON.stringify(result.results.map((r) => ({ request: r.request, stats: r.stats, course: r.course })), null, 2));
  console.log(`\n${report}\nwrote ${out}`);
  process.exit(0);
} else {
  throw new Error("usage: bench:generation | bench:score <review.csv>");
}
