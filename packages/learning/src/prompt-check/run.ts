import { createGateway, type GatewayConfig, type Provider, type ProviderName, type Target, type Tier } from "@tutorio/ai";
import { NOT_EXERCISED, PROMPT_CASES, type PromptCase } from "./cases";

export interface TargetRef {
  tier: Tier;
  provider: ProviderName;
  model: string;
  /** Why this target was not run, when it was not. */
  skipped?: string;
}

export interface CaseResult {
  caseId: string;
  role: string;
  tier: Tier;
  provider: string;
  model: string;
  status: "pass" | "fail" | "skipped";
  /** `schema` when the reply did not parse against the role's schema, `check` when it parsed but broke a rule. */
  failure?: "call" | "schema" | "check";
  problems: string[];
  latencyMs: number;
  tokens: number;
}

export interface PromptCheckReport {
  startedAt: string;
  /** "fake" for the dry run, "real" when providers with keys were called. */
  mode: "fake" | "real";
  results: CaseResult[];
  notExercised: { role: string; reason: string }[];
  summary: { total: number; passed: number; failed: number; skipped: number; byTier: Record<string, { passed: number; failed: number; skipped: number }> };
}

/** Every distinct target the config names for the tiers the cases use. */
export function configuredTargets(config: GatewayConfig, tiers: readonly Tier[]): TargetRef[] {
  return tiers.flatMap((tier) => config.tiers[tier].targets.map((t) => ({ tier, provider: t.provider, model: t.model })));
}

export interface PromptCheckOptions {
  config: GatewayConfig;
  providers: Provider[];
  mode: "fake" | "real";
  now: () => Date;
  /** Only these case ids; default all. */
  only?: readonly string[];
  /** Pause between real calls, for free-tier rate limits. */
  pauseMs?: number;
  onProgress?: (line: string) => void;
}

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * A gateway pinned to one target on the case's tier, so a case measures that model and not the failover chain. The
 * other tiers are left empty: putting the same target on every tier would make the verifier share the question
 * writer's family, which the load check rightly refuses.
 */
function pinned(caseTier: Tier, t: Target, providers: Provider[]) {
  const empty = { targets: [] };
  const tiers: Record<Tier, { targets: Target[] }> = { fast: empty, standard: empty, reasoning: empty, verifier: empty };
  tiers[caseTier] = { targets: [{ ...t, timeoutMs: t.timeoutMs ?? 120_000 }] };
  return createGateway({ config: { tiers, retriesPerTarget: 1, failureThreshold: 1_000 }, providers });
}

export async function runPromptCheck(opts: PromptCheckOptions): Promise<PromptCheckReport> {
  const cases: PromptCase[] = PROMPT_CASES.filter((c) => opts.only === undefined || opts.only.includes(c.id));
  const available = new Set(opts.providers.filter((p) => p.available).map((p) => p.name));
  const results: CaseResult[] = [];
  for (const c of cases) {
    for (const target of opts.config.tiers[c.tier].targets) {
      const base = { caseId: c.id, role: c.role, tier: c.tier, provider: target.provider, model: target.model };
      const skip = (reason: string): void => {
        results.push({ ...base, status: "skipped", problems: [reason], latencyMs: 0, tokens: 0 });
      };
      if (!available.has(target.provider)) {
        skip(`no ${target.provider} key`);
        continue;
      }
      if (opts.mode === "real" && target.model.startsWith("TODO")) {
        skip("placeholder model id (see docs/MODEL_SELECTION_RUNBOOK.md)");
        continue;
      }
      const gateway = pinned(c.tier, target, opts.providers);
      const res = await gateway.call({ tier: c.tier, role: c.role, ...c.prompt, schema: c.schema, traceId: `${c.id}-${target.model}` });
      if (!res.ok) {
        results.push({ ...base, status: "fail", failure: res.runs.some((r) => r.status === "invalid_output") ? "schema" : "call", problems: [res.error.message], latencyMs: res.runs.at(-1)?.latencyMs ?? 0, tokens: 0 });
      } else {
        const problems = c.check(res.output);
        results.push({
          ...base,
          status: problems.length === 0 ? "pass" : "fail",
          ...(problems.length > 0 && { failure: "check" as const }),
          problems,
          latencyMs: res.run.latencyMs,
          tokens: res.run.tokensIn + res.run.tokensOut,
        });
      }
      const last = results.at(-1);
      opts.onProgress?.(`${c.id} @ ${target.provider}/${target.model}: ${last?.status ?? "?"}`);
      if (opts.mode === "real" && (opts.pauseMs ?? 0) > 0) await sleep(opts.pauseMs ?? 0);
    }
  }
  const byTier: PromptCheckReport["summary"]["byTier"] = {};
  for (const r of results) {
    const t = (byTier[r.tier] ??= { passed: 0, failed: 0, skipped: 0 });
    if (r.status === "pass") t.passed += 1;
    else if (r.status === "fail") t.failed += 1;
    else t.skipped += 1;
  }
  return {
    startedAt: opts.now().toISOString(),
    mode: opts.mode,
    results,
    notExercised: NOT_EXERCISED,
    summary: {
      total: results.length,
      passed: results.filter((r) => r.status === "pass").length,
      failed: results.filter((r) => r.status === "fail").length,
      skipped: results.filter((r) => r.status === "skipped").length,
      byTier,
    },
  };
}

export function renderPromptReport(r: PromptCheckReport): string {
  const lines = [
    `# Prompt check, ${r.startedAt.slice(0, 10)} (${r.mode === "fake" ? "fake provider dry run: proves the harness, not any model" : "real providers"})`,
    "",
    `${String(r.summary.passed)} passed, ${String(r.summary.failed)} failed, ${String(r.summary.skipped)} skipped, of ${String(r.summary.total)} role-by-target runs.`,
    "",
    "| Case | Role | Tier | Target | Result | Notes |",
    "|---|---|---|---|---|---|",
    ...r.results.map((x) => `| ${x.caseId} | ${x.role} | ${x.tier} | ${x.provider}/${x.model} | ${x.status}${x.failure === undefined ? "" : ` (${x.failure})`} | ${x.problems.join("; ").replaceAll("|", "/")} |`),
    "",
    "Not exercised by this check:",
    ...r.notExercised.map((n) => `- ${n.role}: ${n.reason}`),
  ];
  return lines.join("\n");
}
