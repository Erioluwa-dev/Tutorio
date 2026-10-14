// Model capability eval: which model can play which role in the teaching loop.
//   bun run bench:models [--quick] [--model provider/model]... [--only provider/model] [--pause ms] [--out dir]
// Without --model it tries every model named in the default gateway config, plus any given. Needs provider keys in the
// repo-root .env.local. Models run in parallel with each other (separate rate limits) and one call at a time within a model.
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createDefaultProviders, defaultConfig, type ProviderName } from "@tutorio/ai";
import { candidateName, probeModel, renderModelReport, type Candidate, type ModelResult } from "./run";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../../../..");
const args = process.argv.slice(2);
const flag = (name: string): string | undefined => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
};
const extra = args.flatMap((a, i) => (a === "--model" ? [args[i + 1] ?? ""] : []));

const PROVIDERS: readonly string[] = ["openrouter", "gemini", "cleanapis"];
const parse = (s: string): Candidate => {
  const slash = s.indexOf("/");
  const provider = s.slice(0, slash);
  if (slash < 0 || !PROVIDERS.includes(provider)) throw new Error(`--model expects provider/model with provider one of ${PROVIDERS.join(", ")}: got "${s}"`);
  return { provider: provider as ProviderName, model: s.slice(slash + 1) };
};

const providers = createDefaultProviders(process.env);
const available = new Set(providers.filter((p) => p.available).map((p) => p.name));
const fromConfig = Object.values(defaultConfig.tiers).flatMap((t) => t.targets).filter((t) => !t.model.startsWith("TODO"));
const candidates = [...new Map([...fromConfig.map((t) => ({ provider: t.provider, model: t.model })), ...extra.map(parse)].map((c) => [candidateName(c), c])).values()];
const only = flag("--only");
const runnable = candidates.filter((c) => available.has(c.provider) && (only === undefined || candidateName(c) === only));
for (const c of candidates) if (!available.has(c.provider)) console.log(`skipping ${candidateName(c)}: no ${c.provider} key`);
if (runnable.length === 0) throw new Error("No candidate has a provider key: set GEMINI_API_KEY, OPENROUTER_API_KEY or CLEANAPIS_API_KEY in the repo-root .env.local");

const when = new Date();
const opts = { seed: 20261011, scale: args.includes("--quick") ? ("quick" as const) : ("full" as const), pauseMs: Number(flag("--pause") ?? 3_000) };
const out = flag("--out") ?? join(repoRoot, "benchmark-results", `models-${when.toISOString().replaceAll(":", "-")}`);

const settled = await Promise.all(
  runnable.map(async (c) => {
    try {
      return [candidateName(c), await probeModel(c, providers, { ...opts, onProgress: (line) => { console.log(line); } })] as const;
    } catch (error) {
      console.error(`${candidateName(c)} failed: ${error instanceof Error ? error.message : String(error)}`);
      return null;
    }
  }),
);
const results = new Map<string, ModelResult>(settled.filter((x): x is readonly [string, ModelResult] => x !== null));

mkdirSync(out, { recursive: true });
const report = renderModelReport(results, when, opts);
writeFileSync(join(out, "report.md"), report);
writeFileSync(join(out, "raw.json"), JSON.stringify(Object.fromEntries(results), null, 2));
console.log(`\n${report}\nwrote ${out}`);
