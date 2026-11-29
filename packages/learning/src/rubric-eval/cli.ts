// Rubric grading against human marks (E-017, D-32).
//   bun run --cwd packages/learning eval:rubric <marks.csv...>   grade every answer with the real models and compare
//   bun run --cwd packages/learning eval:rubric --fake           dry run on the in-process fake provider and the SYNTHETIC fixture
// Options: --pause MS (between answers, default 2000 for real runs), --out DIR (default benchmark-results/).
// Writes rubric-<date>.md and .json and prints the pass/fail line. Exit code 0 only when the D-32 bar is met on real data.
// Input columns: question_id, rubric_json, prompt, answer, human_outcome, human_criteria_json (optional), marker_id,
// grading_mode (optional: learning or exam). Several CSVs are read as one set.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createDefaultProviders, createGateway, defaultConfig } from "@tutorio/ai";
import { createFakeProviders } from "../fake-ai";
import { loadRubricEvalRows, RubricEvalInputError } from "./load";
import { renderRubricReport, rubricReportJson } from "./report";
import { runRubricEval } from "./runner";
import { syntheticCsv } from "./synthetic";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../../../..");
const args = process.argv.slice(2);
const flag = (name: string): string | undefined => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
};
const fake = args.includes("--fake");
const valueFlags = new Set(["--pause", "--out"]);
const files = args.filter((a, i) => !a.startsWith("--") && !valueFlags.has(args[i - 1] ?? ""));

try {
  if (files.length === 0 && !fake) throw new Error("Give at least one marks CSV, or pass --fake for a dry run on the synthetic fixture");
  const sources = files.length === 0 ? ["synthetic fixture"] : files;
  const rows = files.length === 0 ? loadRubricEvalRows(syntheticCsv(), "synthetic fixture") : files.flatMap((f) => loadRubricEvalRows(readFileSync(f, "utf8"), f));

  const providers = fake ? createFakeProviders() : createDefaultProviders(process.env);
  if (!providers.some((p) => p.available)) {
    throw new Error("No AI provider key found: set GEMINI_API_KEY, OPENROUTER_API_KEY or CLEANAPIS_API_KEY in the repo-root .env.local, or pass --fake");
  }
  const when = new Date();
  const gateway = createGateway({ config: defaultConfig, providers });
  const result = await runRubricEval({ gateway, pauseMs: Number(flag("--pause") ?? (fake ? 0 : 2_000)), onProgress: (line) => { console.log(line); } }, rows);

  const meta = { when, mode: fake ? "fake" : "real", sources } as const;
  const stamp = `${fake ? "fake-" : ""}${when.toISOString().replaceAll(":", "-")}`;
  const out = flag("--out") ?? join(repoRoot, "benchmark-results");
  mkdirSync(out, { recursive: true });
  const report = renderRubricReport(result, meta);
  writeFileSync(join(out, `rubric-${stamp}.md`), report);
  writeFileSync(join(out, `rubric-${stamp}.json`), JSON.stringify(rubricReportJson(result, meta), null, 2));
  console.log(`\n${report}\nwrote ${join(out, `rubric-${stamp}`)}.md and .json`);
  console.log(result.gate.open ? "E-017: PASS (D-32 met)" : `E-017: NOT PASSED (${result.gate.reasons.length === 0 ? "gate closed" : result.gate.reasons.join("; ")})`);
  process.exit(result.gate.open ? 0 : 1);
} catch (e) {
  console.error(e instanceof RubricEvalInputError ? e.message : e instanceof Error ? e.message : "rubric eval failed");
  process.exit(2);
}
