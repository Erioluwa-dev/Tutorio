// Generation benchmark (G-009).
//   bun run bench:generation                  run the golden requests against the real models
//   bun run bench:generation -- --domain communication,computing,social_studies,statistics
//                                             run only those domains or areas (requests that must be refused always run)
//   bun run bench:score <review.csv>          score a filled-in human review
// The run uses an in-process database (never Neon) and needs at least one provider key in the repo-root .env.local.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createDefaultProviders, createGateway, defaultConfig, type RunRecord } from "@tutorio/ai";
import { GENERATION_BENCHMARK, GENERATION_EQUIVALENT_PAIRS } from "@tutorio/content";
import { createTestDb } from "@tutorio/db/testing";
import { parseSelection, renderReport, reviewCsv, runGenerationBenchmark, scoreReview, selectBenchmark, summarize } from "./benchmark";
import { createCodeRunner } from "./code-runner";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
const [command, ...rest] = process.argv.slice(2);
const domainFlag = rest.indexOf("--domain");
const selection = domainFlag >= 0 ? parseSelection(rest[domainFlag + 1] ?? "") : [];
// The first argument that is not the --domain flag or its value.
const arg = rest.filter((a, i) => a !== "--domain" && (domainFlag < 0 || i !== domainFlag + 1))[0];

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
  const codeRunner = createCodeRunner();
  // The report only counts calls; the provider error kinds explain why a run failed.
  const failedRuns: RunRecord[] = [];
  console.log(`code execution: ${codeRunner === null ? "unavailable (solver only)" : "available"}`);
  const chosen = selectBenchmark(GENERATION_BENCHMARK, GENERATION_EQUIVALENT_PAIRS, selection);
  if (selection.length > 0) console.log(`filtered to ${selection.join(", ")}: ${String(chosen.requests.length)} requests`);
  const result = await runGenerationBenchmark(
    { db: await createTestDb(), gateway: createGateway({ config: defaultConfig, providers, onRun: (r) => { if (r.status !== "succeeded") failedRuns.push(r); } }), codeRunner, pauseMs: 60_000 },
    chosen.requests,
    chosen.pairs,
    (line) => {
      console.log(line);
    },
  );
  mkdirSync(out, { recursive: true });
  const failureCounts = new Map<string, number>();
  for (const r of failedRuns) {
    const k = `| ${r.role} | ${r.provider}/${r.model} | ${r.error ?? r.status} |`;
    failureCounts.set(k, (failureCounts.get(k) ?? 0) + 1);
  }
  const failureTable = [...failureCounts].map(([k, n]) => `${k} ${String(n)} |`);
  const report =
    renderReport(result, summarize(result), when, selection) +
    (failureTable.length === 0 ? "" : ["", "## Provider failures", "", "| Role | Model | Error | Count |", "|---|---|---|---|", ...failureTable, ""].join("\n"));
  writeFileSync(join(out, "report.md"), report);
  writeFileSync(join(out, "review.csv"), reviewCsv(result));
  writeFileSync(join(out, "courses.json"), JSON.stringify(result.results.map((r) => ({ request: r.request, stats: r.stats, course: r.course })), null, 2));
  console.log(`\n${report}\nwrote ${out}`);
  process.exit(0);
} else {
  throw new Error("usage: bench:generation | bench:score <review.csv>");
}
