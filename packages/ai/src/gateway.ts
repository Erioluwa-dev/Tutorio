import { z } from "zod";
import type { GatewayConfig, Target, Tier } from "./config";
import type { FetchLike, Provider, ProviderErrorKind } from "./provider";

export type RunStatus = "succeeded" | "failed" | "invalid_output" | "timed_out";

/** Shaped for the db `agent_run` table. Never contains prompt/answer content. */
export interface RunRecord {
  traceId: string;
  role: string;
  tier: Tier;
  provider: string;
  model: string;
  status: RunStatus;
  latencyMs: number;
  tokensIn: number;
  tokensOut: number;
  costEstimate: number;
  error?: string;
  /** From the provider's `Retry-After` header on a 429, when one was sent. */
  retryAfterMs?: number;
}

export interface CallInput<T extends z.ZodType> {
  tier: Tier;
  role: string;
  system: string;
  user: string;
  schema: T;
  traceId: string;
}

export type CallResult<O> =
  | { ok: true; output: O; run: RunRecord }
  | { ok: false; error: { code: "no_targets" | "all_failed"; message: string }; runs: RunRecord[] };

export interface GatewayOptions {
  config: GatewayConfig;
  providers: Provider[];
  fetch?: FetchLike;
  now?: () => number;
  onRun?: (run: RunRecord) => void;
}

interface Health {
  failures: number;
  openUntil: number;
  trial: boolean;
}

export function createGateway(opts: GatewayOptions) {
  const { config } = opts;
  const now = opts.now ?? (() => Date.now());
  const threshold = config.failureThreshold ?? 3;
  const cooldownMs = config.cooldownMs ?? 60_000;
  const retries = config.retriesPerTarget ?? 1;
  const defaultTimeout = config.defaultTimeoutMs ?? 30_000;
  const providers = new Map(opts.providers.map((p) => [p.name, p]));
  const health = new Map<string, Health>();
  const rotation = new Map<Tier, number>();

  const key = (t: Target) => `${t.provider}/${t.model}`;
  const h = (t: Target): Health => {
    let s = health.get(key(t));
    if (!s) health.set(key(t), (s = { failures: 0, openUntil: 0, trial: false }));
    return s;
  };
  /** Non-claiming check used when ordering targets. */
  const isHealthy = (t: Target) => {
    const s = h(t);
    return s.failures < threshold || (now() >= s.openUntil && !s.trial);
  };
  /** Claims the half-open trial slot if the circuit is past cooldown. */
  const tryAcquire = (t: Target) => {
    const s = h(t);
    if (s.failures < threshold) return true;
    if (now() < s.openUntil || s.trial) return false;
    s.trial = true;
    return true;
  };
  const record = (t: Target, success: boolean) => {
    const s = h(t);
    s.trial = false;
    if (success) {
      s.failures = 0;
      s.openUntil = 0;
    } else {
      s.failures += 1;
      if (s.failures >= threshold) s.openUntil = now() + cooldownMs;
    }
  };

  function emit(run: RunRecord) {
    try {
      opts.onRun?.(run);
    } catch {
      /* telemetry must never break a call */
    }
  }

  function cost(t: Target, tin: number, tout: number) {
    return (tin * (t.inputCostPerMTok ?? 0) + tout * (t.outputCostPerMTok ?? 0)) / 1_000_000;
  }

  async function call<T extends z.ZodType>(input: CallInput<T>): Promise<CallResult<z.output<T>>> {
    const tierCfg = config.tiers[input.tier];
    let candidates = tierCfg.targets.flatMap((target) => {
      const provider = providers.get(target.provider);
      return provider?.available && isHealthy(target) ? [{ target, provider }] : [];
    });
    if (tierCfg.strategy === "rotate" && candidates.length > 1) {
      const n = rotation.get(input.tier) ?? 0;
      rotation.set(input.tier, n + 1);
      const start = n % candidates.length;
      candidates = [...candidates.slice(start), ...candidates.slice(0, start)];
    }
    const runs: RunRecord[] = [];
    if (candidates.length === 0) {
      return { ok: false, error: { code: "no_targets", message: `no available targets for tier ${input.tier}` }, runs };
    }

    const { $schema: _ignored, ...jsonSchema } = z.toJSONSchema(input.schema) as Record<string, unknown>;
    const schemaName = input.role.replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 64) || "output";

    for (const { target, provider } of candidates) {
      for (let attempt = 0; attempt <= retries; attempt++) {
        if (!tryAcquire(target)) break;
        const started = now();
        const res = await provider.complete({
          model: target.model,
          system: input.system,
          user: input.user,
          schemaName,
          jsonSchema,
          timeoutMs: target.timeoutMs ?? defaultTimeout,
          maxOutputTokens: target.maxOutputTokens,
          fetch: opts.fetch,
        });
        const latencyMs = Math.max(0, now() - started);
        const base = {
          traceId: input.traceId,
          role: input.role,
          tier: input.tier,
          provider: target.provider,
          model: target.model,
          latencyMs,
        };

        let failKind: ProviderErrorKind | "invalid_json" | "schema_mismatch" | undefined;
        let tokensIn = 0;
        let tokensOut = 0;
        let output: z.output<T> | undefined;
        let detail = "";
        if (res.ok) {
          tokensIn = res.tokensIn;
          tokensOut = res.tokensOut;
          let parsed: unknown;
          let jsonOk = true;
          try {
            parsed = JSON.parse(res.content);
          } catch {
            jsonOk = false;
          }
          if (!jsonOk) failKind = "invalid_json";
          else {
            const v = input.schema.safeParse(parsed);
            if (v.success) output = v.data;
            else {
              failKind = "schema_mismatch";
              // paths and codes only: issue messages can echo model/student content
              detail = ":" + v.error.issues.map((i) => `${i.path.join(".")}/${i.code}`).slice(0, 5).join(",");
            }
          }
        } else {
          failKind = res.kind;
          detail = res.status ? `:${String(res.status)}` : "";
        }

        if (!failKind) {
          record(target, true);
          const run: RunRecord = {
            ...base,
            status: "succeeded",
            tokensIn,
            tokensOut,
            costEstimate: cost(target, tokensIn, tokensOut),
          };
          emit(run);
          return { ok: true, output: output as z.output<T>, run };
        }

        record(target, false);
        const status: RunStatus =
          failKind === "timeout"
            ? "timed_out"
            : failKind === "invalid_json" || failKind === "schema_mismatch"
              ? "invalid_output"
              : "failed";
        const wait = res.ok ? undefined : res.retryAfterMs;
        const run: RunRecord = {
          ...base,
          status,
          tokensIn,
          tokensOut,
          costEstimate: cost(target, tokensIn, tokensOut),
          error: failKind + detail,
          ...(wait === undefined ? {} : { retryAfterMs: wait }),
        };
        runs.push(run);
        emit(run);
        if (failKind !== "timeout" && failKind !== "http_5xx") break; // only these are retried
      }
    }
    return { ok: false, error: { code: "all_failed", message: `all targets failed for tier ${input.tier}` }, runs };
  }

  return { call };
}

export type Gateway = ReturnType<typeof createGateway>;
