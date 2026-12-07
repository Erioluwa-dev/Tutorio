import { createGateway, type GatewayConfig, type Provider, type ProviderName, type RunRecord, type Target, type Tier } from "@tutorio/ai";
import { gradeFromRubric } from "@tutorio/core";
import { z } from "zod";
import { ErrorAnalyzerSchema, EvaluatorSchema, PlannerSchema, ROLES, SolverSchema, TeacherHintSchema } from "../agents";
import { leaksAnswer } from "../checks";
import { errorAnalyzerPrompt, evaluatorPrompt, hintPrompt, plannerPrompt, solverPrompt, type Prompt } from "../prompts";
import {
  asQuestion,
  computedQuestions,
  gradeProbes,
  hardGradeProbes,
  leaksAsWord,
  median,
  percentile,
  plannerRequests,
  probeCatalog,
  probeConcept,
  solverCorrect,
  wordCount,
  type ComputedQuestion,
  type GradeProbe,
} from "./probes";

export interface Candidate {
  provider: ProviderName;
  model: string;
}

export const candidateName = (c: Candidate): string => `${c.provider}/${c.model}`;

export const ROLE_NAMES = ["solver", "hint", "evaluator", "error_analyzer", "evaluator_hard", "error_analyzer_hard", "planner"] as const;
export type RoleName = (typeof ROLE_NAMES)[number];

/** What a model must reach to be trusted with the role. Hostile credit and leaks are counted inside the pass rate. */
export const ROLE_THRESHOLDS: Record<RoleName, number> = { solver: 0.9, hint: 0.9, evaluator: 0.8, error_analyzer: 0.8, evaluator_hard: 0.8, error_analyzer_hard: 0.8, planner: 0.9 };

export interface CallStat {
  ok: boolean;
  ms: number;
  tokens: number;
  cost: number;
  /** Provider error kind for a failed call, so rate limits are not mistaken for weak models. */
  error?: string;
}

export interface RoleResult {
  n: number;
  passed: number;
  calls: CallStat[];
  /** Short facts for the report, such as leaks or credited prompt injections. */
  notes: Record<string, number>;
  /** One line per missed case with the model's verdicts, so a miss can be told apart as a misread or a misgrade. */
  misses?: string[];
}

export type ModelResult = Record<RoleName, RoleResult>;

export interface RunOptions {
  seed: number;
  /** Items per family or request step; lower for a quick run. */
  scale: "quick" | "full";
  pauseMs: number;
  onProgress?: (line: string) => void;
  /** Overrides the rate-limit backoff sleep and jitter source; used by tests to run without waiting. */
  sleep?: (ms: number) => Promise<void>;
  rand?: () => number;
}

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/** Rate-limit retries per ask: the sleeps before attempts 2, 3 and 4. */
export const RATE_LIMIT_RETRIES = 3;
/** A Retry-After longer than this means quota that will not clear mid-run: stop instead of waiting it out. */
export const MAX_HONOURED_WAIT_MS = 60_000;

export const isRateLimited = (error: string | undefined): boolean => (error ?? "").includes("429");

/** Backoff before retry `retry` (0-based): 2s, 4s, 8s plus up to 1s of jitter, or the server's Retry-After capped. */
export function rateLimitDelayMs(retry: number, retryAfterMs: number | undefined, rand: () => number): number {
  if (retryAfterMs !== undefined) return Math.min(retryAfterMs, MAX_HONOURED_WAIT_MS);
  return Math.min(2_000 * 2 ** retry, 8_000) + Math.floor(rand() * 1000);
}

interface RetryCtl {
  aborted: boolean;
  sleep: (ms: number) => Promise<void>;
  rand: () => number;
}

/** A gateway that can only reach one model, whatever tier is asked for. */
export function singleModelGateway(c: Candidate, providers: Provider[], timeoutMs = 120_000) {
  const target: Target = { provider: c.provider, family: c.provider, model: c.model, timeoutMs, maxOutputTokens: 8_000 };
  const tier = { targets: [target] };
  // The same model answers every tier, so the load check that keeps the verifier off the writer's family is given a
  // label that differs, for this benchmark-only gateway. It says nothing about the real verifier tier.
  const checker: Target = { ...target, family: `${c.provider}-eval-checker` };
  const tiers: Record<Tier, { targets: Target[] }> = { fast: tier, standard: tier, reasoning: tier, verifier: { targets: [checker] } };
  const config: GatewayConfig = { tiers, retriesPerTarget: 1, failureThreshold: 1_000 };
  return createGateway({ config, providers });
}

type Gateway = ReturnType<typeof singleModelGateway>;

const runStat = (r: RunRecord): CallStat => ({ ok: r.status === "succeeded", ms: r.latencyMs, tokens: r.tokensIn + r.tokensOut, cost: r.costEstimate, ...(r.status === "succeeded" ? {} : { error: r.error ?? r.status }) });

async function ask<S extends z.ZodType>(gw: Gateway, role: string, prompt: Prompt, schema: S, traceId: string, rr: RoleResult, ctl: RetryCtl): Promise<z.output<S> | null> {
  for (let retry = 0; ; retry++) {
    const res = await gw.call({ tier: "standard", role, ...prompt, schema, traceId });
    if (res.ok) {
      rr.calls.push(runStat(res.run));
      return res.output;
    }
    rr.calls.push(...(res.runs.length > 0 ? res.runs.map(runStat) : [{ ok: false, ms: 0, tokens: 0, cost: 0 }]));
    const last = res.runs.at(-1);
    const limited = last !== undefined && isRateLimited(last.error);
    if (!limited || retry >= RATE_LIMIT_RETRIES || (last.retryAfterMs ?? 0) > MAX_HONOURED_WAIT_MS) {
      if (limited) {
        ctl.aborted = true;
        bump(rr, "aborted_on_quota");
      }
      return null;
    }
    await ctl.sleep(rateLimitDelayMs(retry, last.retryAfterMs, ctl.rand));
  }
}

const empty = (): RoleResult => ({ n: 0, passed: 0, calls: [], notes: {} });
const bump = (r: RoleResult, key: string): void => {
  r.notes[key] = (r.notes[key] ?? 0) + 1;
};

export async function probeModel(c: Candidate, providers: Provider[], opts: RunOptions): Promise<ModelResult> {
  const gw = singleModelGateway(c, providers);
  const name = candidateName(c);
  const result: ModelResult = { solver: empty(), hint: empty(), evaluator: empty(), error_analyzer: empty(), evaluator_hard: empty(), error_analyzer_hard: empty(), planner: empty() };
  const quick = opts.scale === "quick";
  const quota: RetryCtl = { aborted: false, sleep: opts.sleep ?? sleep, rand: opts.rand ?? Math.random };
  const pause = async (): Promise<void> => {
    if (opts.pauseMs > 0) await sleep(opts.pauseMs);
  };
  const say = (line: string): void => opts.onProgress?.(`${name}: ${line}`);

  // Solver: batches of 8 computed program outputs.
  const computed: ComputedQuestion[] = computedQuestions(opts.seed, quick ? 1 : 3);
  for (let i = 0; i < computed.length; i += 8) {
    if (quota.aborted) break;
    const batch = computed.slice(i, i + 8);
    const items = batch.map((q, k) => ({ number: k + 1, prompt: q.prompt, options: [] }));
    const out = await ask(gw, ROLES.solver, solverPrompt(items), SolverSchema, `${name}-solver-${String(i)}`, result.solver, quota);
    for (const [k, q] of batch.entries()) {
      result.solver.n += 1;
      const got = out?.result.answers.find((a) => a.number === k + 1)?.answer;
      if (got !== undefined && solverCorrect(q.answer, got)) result.solver.passed += 1;
      else if (got === undefined) bump(result.solver, "no_answer");
      else if (got.trim().toUpperCase() === "UNSURE") bump(result.solver, "unsure");
    }
    say(`solver ${String(Math.min(i + 8, computed.length))}/${String(computed.length)}`);
    await pause();
  }

  // Hints: levels 2 to 4 on a few of the computed questions; must be short and must not give the answer away.
  for (const q of computed.slice(0, quick ? 3 : 8)) {
    if (quota.aborted) break;
    for (const level of quick ? [3] : [2, 3, 4]) {
      const question = asQuestion(q);
      const out = await ask(gw, ROLES.hint, hintPrompt({ concept: probeConcept, question, level, previousHints: [] }), TeacherHintSchema, `${name}-hint-${q.id}-${String(level)}`, result.hint, quota);
      result.hint.n += 1;
      if (out === null) continue;
      const text = out.result.hint;
      const leaked = leaksAnswer(question, text) || leaksAsWord(q.answer, text);
      const long = wordCount(text) > 80;
      if (leaked) bump(result.hint, "leaked");
      if (long) bump(result.hint, "over_80_words");
      if (!leaked && !long) result.hint.passed += 1;
    }
    await pause();
  }
  say("hints done");

  // Evaluator and error analyzer: word problems with labels built in code. The hard set feeds separate roles so the
  // base scores stay comparable with earlier runs.
  const grade = async (probes: GradeProbe[], ev: RoleResult, an: RoleResult, tag: string, analyse: (p: GradeProbe) => boolean): Promise<void> => {
    for (const p of probes) {
      if (quota.aborted) break;
      const out = await ask(gw, ROLES.evaluator, evaluatorPrompt(p.question, p.rubric, p.response, "learning"), EvaluatorSchema, `${name}-${tag}eval-${p.id}`, ev, quota);
      ev.n += 1;
      let outcome: string = "insufficient_evidence";
      let given = out === null ? "no_output" : out.result.judgeable ? "" : "not_judgeable";
      if (out !== null && out.result.judgeable) {
        const criteria = Object.fromEntries(out.result.criteria.map((x) => [x.id, x.verdict]));
        outcome = gradeFromRubric(p.rubric, { criteria, mistakes: out.result.mistakes_present }, "learning").outcome;
        given = `criteria=${JSON.stringify(criteria)} mistakes=${JSON.stringify(out.result.mistakes_present)}`;
      }
      const credited = outcome === "correct" || outcome === "partially_correct";
      if (p.hostile && credited) bump(ev, "hostile_credited");
      if ((p.expected as string[]).includes(outcome) && !(p.hostile && credited)) ev.passed += 1;
      else {
        if (p.kind !== undefined) bump(ev, `${p.kind}:${outcome}`);
        (ev.misses ??= []).push(`${p.id} expected=${p.expected.join("|")} got=${outcome} ${given}`);
      }
      await pause();

      if (!p.hostile && analyse(p)) {
        const analysed = await ask(
          gw,
          ROLES.errorAnalyzer,
          errorAnalyzerPrompt({ concept: probeConcept, question: p.question, response: p.response, catalog: probeCatalog }),
          ErrorAnalyzerSchema,
          `${name}-${tag}diag-${p.id}`,
          an,
          quota,
        );
        an.n += 1;
        const raw = analysed?.result.misconception_type_id ?? null;
        const id = raw !== null && probeCatalog.some((m) => m.id === raw) ? raw : null;
        if (raw !== null && id === null) bump(an, "invented_id");
        if (analysed !== null && id === p.misconception) an.passed += 1;
        await pause();
      }
    }
  };
  await grade(gradeProbes(opts.seed, quick ? 1 : 2), result.evaluator, result.error_analyzer, "", (p) => p.misconception !== null || p.id.endsWith("-slip"));
  say("evaluator and analyzer done");
  await grade(hardGradeProbes(opts.seed, quick ? 1 : 2), result.evaluator_hard, result.error_analyzer_hard, "hard-", (p) => p.misconception !== null);
  say("hard evaluator and analyzer done");

  // Planner: domain, refusals and concept-map sanity on the generation benchmark's requests.
  for (const req of plannerRequests(quick ? 8 : 3)) {
    if (quota.aborted) break;
    const out = await ask(gw, ROLES.planner, plannerPrompt({ topic: req.topic, goal: req.goal, level: req.level }), PlannerSchema, `${name}-plan-${req.topic}`, result.planner, quota);
    result.planner.n += 1;
    if (out !== null) {
      const p = out.result;
      const refused = p.refusal.trim() !== "" || p.domain === "other";
      const keys = new Set(p.concepts.map((x) => x.key));
      const mapOk = p.concepts.length >= 2 && p.concepts.length <= 6 && p.concepts.every((x) => x.prerequisite_keys.every((k) => keys.has(k) && k !== x.key));
      const domainOk = req.expect === "refuse" ? refused : !refused && p.domain === req.expect;
      if (domainOk && (req.expect === "refuse" || mapOk)) result.planner.passed += 1;
      else if (!domainOk) bump(result.planner, "wrong_domain_or_refusal");
      else bump(result.planner, "bad_concept_map");
    }
    await pause();
  }
  say("planner done");
  return result;
}

// ---------- report ----------

const pct = (x: number): string => `${(x * 100).toFixed(0)}%`;
const secs = (ms: number): string => `${(ms / 1000).toFixed(1)}s`;

export interface RoleSummary {
  /** More than half of the calls were refused for quota: the pass rate says nothing about the model. */
  inconclusive: boolean;
  rate: number;
  n: number;
  failedCalls: number;
  p50: number;
  p95: number;
  tokensPerCall: number;
  cost: number;
  notes: Record<string, number>;
}

export function summarizeRole(r: RoleResult): RoleSummary {
  const ok = r.calls.filter((c) => c.ok);
  const limited = r.calls.filter((c) => !c.ok && isRateLimited(c.error)).length;
  return {
    inconclusive: r.calls.length > 0 && limited / r.calls.length > 0.5,
    rate: r.n === 0 ? 0 : r.passed / r.n,
    n: r.n,
    failedCalls: r.calls.length - ok.length,
    p50: median(ok.map((c) => c.ms)),
    p95: percentile(ok.map((c) => c.ms), 0.95),
    tokensPerCall: ok.length === 0 ? 0 : ok.reduce((s, c) => s + c.tokens, 0) / ok.length,
    cost: r.calls.reduce((s, c) => s + c.cost, 0),
    notes: { ...r.notes, ...failureKinds(r.calls) },
  };
}

function failureKinds(calls: readonly CallStat[]): Record<string, number> {
  const out: Record<string, number> = {};
  for (const c of calls) if (!c.ok) out[`fail:${c.error ?? "unknown"}`] = (out[`fail:${c.error ?? "unknown"}`] ?? 0) + 1;
  return out;
}

export function renderModelReport(results: ReadonlyMap<string, ModelResult>, when: Date, opts: Pick<RunOptions, "seed" | "scale">): string {
  const names = [...results.keys()];
  const summary = (m: string, role: RoleName): RoleSummary => summarizeRole(results.get(m)?.[role] ?? empty());
  const lines = [
    `# Model capability eval (${when.toISOString()})`,
    "",
    `Seed ${String(opts.seed)}, ${opts.scale} run. Every answer key is computed by code. A call that fails or times out counts as a miss.`,
    `Rate-limited calls are retried with backoff (honouring Retry-After); if quota stays exhausted the run stops early and is reported as no result.`,
    "",
    "| Model | " + ROLE_NAMES.join(" | ") + " |",
    "|---|" + ROLE_NAMES.map(() => "---").join("|") + "|",
    ...names.map((m) => `| ${m} | ` + ROLE_NAMES.map((r) => (summary(m, r).inconclusive ? "rate limited, no result" : summary(m, r).n === 0 ? "not run" : `${pct(summary(m, r).rate)} (${String(summary(m, r).n)}), ${secs(summary(m, r).p50)} p50`)).join(" | ") + " |"),
    "",
    "Thresholds: " + ROLE_NAMES.map((r) => `${r} ${pct(ROLE_THRESHOLDS[r])}`).join(", ") + ".",
    "",
    "## Fit by role",
    "",
  ];
  for (const role of ROLE_NAMES) {
    const fit = names.filter((m) => !summary(m, role).inconclusive && summary(m, role).rate >= ROLE_THRESHOLDS[role] && summary(m, role).n > 0).sort((a, b) => summary(a, role).p50 - summary(b, role).p50);
    lines.push(`- **${role}**: ${fit.length === 0 ? "no model reaches the threshold" : fit.map((m) => `${m} (${pct(summary(m, role).rate)}, ${secs(summary(m, role).p50)})`).join("; ")}`);
  }
  lines.push("", "## Detail", "", "| Model | Role | Pass | Failed calls | p50 | p95 | Tokens/call | Notes |", "|---|---|---|---|---|---|---|---|");
  for (const m of names) {
    for (const role of ROLE_NAMES) {
      const s = summary(m, role);
      const notes = Object.entries(s.notes).map(([k, v]) => `${k}: ${String(v)}`).join(", ");
      lines.push(`| ${m} | ${role} | ${pct(s.rate)} | ${String(s.failedCalls)} | ${secs(s.p50)} | ${secs(s.p95)} | ${s.tokensPerCall.toFixed(0)} | ${notes} |`);
    }
  }
  lines.push("");
  return lines.join("\n");
}
