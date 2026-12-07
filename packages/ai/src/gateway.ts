import { z } from "zod";
import {
  ATTACHMENT_TOKENS,
  CHARS_PER_TOKEN,
  MIN_REPLY_TOKENS,
  effectiveLevel,
  roleLimits,
  targetsFor,
  validateConfig,
  type Capability,
  type GatewayConfig,
  type Target,
  type ThinkingLevel,
  type Tier,
} from "./config";
import type { Attachment, FetchLike, Provider, ProviderErrorKind, ProviderRequest } from "./provider";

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
  /** Present when the call carried attachments: counts and sizes only, never content. */
  attachments?: { count: number; bytes: number; mimeTypes: string[] };
}

export interface CallInput<T extends z.ZodType> {
  tier: Tier;
  role: string;
  system: string;
  user: string;
  schema: T;
  traceId: string;
  /**
   * Images/documents sent with the request. They imply the matching capability (`imageInput` / `documentInput`),
   * so only targets that have it are tried. Never logged; only counts, sizes and mime types reach telemetry.
   */
  attachments?: Attachment[];
  /** Extra capabilities this call needs on top of those implied by the attachments. */
  needs?: Capability[];
  /**
   * Targets this call must not use (C-6): every target of a listed provider, or only the listed model of it. Used to get
   * an answer from a different provider than an earlier call. When every capable target is avoided the call fails with
   * `no_targets` and no provider is called. Avoided targets are skipped before any health check, so their state is untouched.
   */
  avoid?: readonly { provider: string; model?: string }[];
  /**
   * Tokens the job may still spend, input and output together (A-006). Each request asks for no more reply than fits in
   * what is left after the input, so the last call of a job cannot overshoot. Omit when no job budget applies.
   */
  budgetTokens?: number;
  /**
   * The student's thinking level (D-39): picks the model order inside the tier. Omitted means Auto. The verifier tier and
   * grading roles ignore it. Callers must read it from the database, never from a request.
   */
  thinkingLevel?: ThinkingLevel;
}

export type GatewayErrorCode = "no_targets" | "all_failed" | "no_capable_target" | "stream_failed" | "over_budget" | "exhausted";

export interface GatewayError {
  /** `exhausted` (A-009): every target that could serve the call is out of quota or money. Not a fault: the caller should wait and retry. */
  code: GatewayErrorCode;
  message: string;
  /** For `no_capable_target`: the capabilities no target in the tier has. */
  missing?: Capability[];
}

export type CallResult<O> =
  | { ok: true; output: O; run: RunRecord }
  | { ok: false; error: GatewayError; runs: RunRecord[] };

/** Thrown from the `deltas` iterator of `gateway.stream` when the stream fails after the first delta. */
export class GatewayStreamError extends Error {
  constructor(
    message: string,
    readonly runs: RunRecord[],
  ) {
    super(message);
    this.name = "GatewayStreamError";
  }
}

/**
 * Streaming API: `const s = gateway.stream(input)`.
 * - `for await (const delta of s.deltas)` yields raw text fragments of the JSON reply as they arrive.
 *   The caller MUST iterate (or `return()`) `deltas`; nothing runs until it is pulled.
 * - `await s.result` resolves once the stream ends with the same `CallResult` shape as `call()`. The full
 *   text is JSON-parsed and validated against `schema` exactly as in `call()`; only then is `ok: true`.
 * - Only targets with the `streaming` capability (and a provider that can stream) are used.
 * - Failover/retry happens only before the first delta. After it, a failure makes `deltas` throw
 *   `GatewayStreamError` and `result` resolve `{ ok: false, error: { code: "stream_failed" } }`.
 *   A reply that completes but fails validation is also `stream_failed` (and `deltas` throws); discard what was shown.
 */
export interface GatewayStream<O> {
  deltas: AsyncGenerator<string, void, void>;
  result: Promise<CallResult<O>>;
}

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
  /** Until when the target is out of quota or money (A-009). Separate from the circuit: it must not look like a fault. */
  exhaustedUntil: number;
}

export function createGateway(opts: GatewayOptions) {
  const { config } = opts;
  validateConfig(config); // a bad config stops the process here, before any student call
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
    if (!s) health.set(key(t), (s = { failures: 0, openUntil: 0, trial: false, exhaustedUntil: 0 }));
    return s;
  };
  const coolingOff = (t: Target) => now() < h(t).exhaustedUntil;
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
      s.exhaustedUntil = 0;
    } else {
      s.failures += 1;
      if (s.failures >= threshold) s.openUntil = now() + cooldownMs;
    }
  };

  /** A quota or billing failure: waits out the cooldown without counting towards the circuit breaker. */
  const recordExhausted = (t: Target) => {
    const s = h(t);
    s.trial = false;
    s.exhaustedUntil = now() + cooldownMs;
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

  /** Capabilities a call needs: explicit ones plus those implied by attachments (and streaming). */
  function needed(input: { attachments?: Attachment[] | undefined; needs?: Capability[] | undefined }, streaming: boolean) {
    const caps = new Set<Capability>(input.needs ?? []);
    for (const a of input.attachments ?? []) caps.add(a.kind === "image" ? "imageInput" : "documentInput");
    if (streaming) caps.add("streaming");
    return [...caps];
  }

  function attachmentMeta(attachments: Attachment[] | undefined): Pick<RunRecord, "attachments"> {
    if (!attachments || attachments.length === 0) return {};
    return {
      attachments: {
        count: attachments.length,
        bytes: attachments.reduce((n, a) => n + Math.floor((a.data.length * 3) / 4) - (a.data.match(/=*$/)?.[0].length ?? 0), 0),
        mimeTypes: [...new Set(attachments.map((a) => a.mimeType))],
      },
    };
  }

  type Candidate = { target: Target; provider: Provider };

  /** Capability filtering happens first and never touches circuit-breaker state. */
  const avoided = (t: Target, avoid: CallInput<z.ZodType>["avoid"]): boolean =>
    (avoid ?? []).some((a) => a.provider === t.provider && (a.model === undefined || a.model === t.model));

  function select(
    tier: Tier,
    level: ThinkingLevel,
    caps: Capability[],
    streaming: boolean,
    avoid?: CallInput<z.ZodType>["avoid"],
  ): { ok: true; candidates: Candidate[]; blocked: boolean } | { ok: false; error: GatewayError } {
    const tierCfg = config.tiers[tier];
    const ordered = targetsFor(tierCfg, level);
    const capable = ordered.filter(
      (t) =>
        caps.every((c) => t.capabilities?.[c] === true) && (!streaming || providers.get(t.provider)?.stream !== undefined),
    );
    if (ordered.length > 0 && capable.length === 0) {
      const missing = caps.filter((c) => !ordered.some((t) => t.capabilities?.[c] === true));
      const lacking = missing.length > 0 ? missing : caps;
      return {
        ok: false,
        error: {
          code: "no_capable_target",
          message: `no target in tier ${tier} supports: ${lacking.join(", ")}`,
          missing: lacking,
        },
      };
    }
    const allowed = capable.filter((t) => !avoided(t, avoid));
    if (capable.length > 0 && allowed.length === 0) {
      return { ok: false, error: { code: "no_targets", message: `every target for tier ${tier} is avoided` } };
    }
    const live = allowed.filter((t) => providers.get(t.provider)?.available === true);
    let candidates = live.flatMap((target) => {
      const provider = providers.get(target.provider);
      return provider !== undefined && !coolingOff(target) && isHealthy(target) ? [{ target, provider }] : [];
    });
    if (candidates.length === 0) {
      // Every keyed target is waiting out a quota or billing failure: say so, so the job waits instead of failing.
      if (live.length > 0 && live.every(coolingOff)) {
        return { ok: false, error: { code: "exhausted", message: `every target for tier ${tier} is out of quota or credit` } };
      }
      return { ok: false, error: { code: "no_targets", message: `no available targets for tier ${tier}` } };
    }
    if (tierCfg.strategy === "rotate" && candidates.length > 1) {
      const n = rotation.get(tier) ?? 0;
      rotation.set(tier, n + 1);
      const start = n % candidates.length;
      candidates = [...candidates.slice(start), ...candidates.slice(0, start)];
    }
    // A keyed target left out for a reason other than quota (an open circuit) means the tier is not simply out of quota.
    const blocked = live.some((t) => !coolingOff(t) && !isHealthy(t));
    return { ok: true, candidates, blocked };
  }

  function jsonSchemaOf(input: CallInput<z.ZodType>) {
    const { $schema: _ignored, ...jsonSchema } = z.toJSONSchema(input.schema) as Record<string, unknown>;
    const schemaName = input.role.replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 64) || "output";
    return { jsonSchema, schemaName };
  }

  const isHigh = (c: number) => c >= 0xd800 && c <= 0xdbff;
  const isLow = (c: number) => c >= 0xdc00 && c <= 0xdfff;

  /** Keeps the head and the tail of `text` (a closing instruction often sits at the end) and marks the cut. */
  function trimMaterials(text: string, room: number): string {
    if (text.length <= room) return text;
    const marker = "\n[... trimmed to fit the input limit ...]\n";
    const keep = Math.max(0, room - marker.length);
    const head = Math.floor(keep / 2);
    const tail = keep - head;
    // Move each cut off a surrogate pair so no half of an emoji is left behind.
    let headEnd = head;
    if (headEnd > 0 && isHigh(text.charCodeAt(headEnd - 1)) && isLow(text.charCodeAt(headEnd))) headEnd -= 1;
    let tailStart = text.length - tail;
    if (tail > 0 && isLow(text.charCodeAt(tailStart)) && isHigh(text.charCodeAt(tailStart - 1))) tailStart += 1;
    return text.slice(0, headEnd) + marker + (tail > 0 ? text.slice(tailStart) : "");
  }

  interface Prepared {
    system: string;
    user: string;
    /** Estimated input tokens of what will actually be sent. */
    inputTokens: number;
    roleCeiling: number;
  }

  /**
   * Applies the role's input limit before anything is sent: the system text (the instructions) is kept whole and the
   * user text (the materials) is trimmed to what is left. Attachments cannot be cut, so they only count against the limit.
   */
  function prepare(input: CallInput<z.ZodType>): Prepared {
    const limits = roleLimits(input.role);
    const attachmentTokens = (input.attachments?.length ?? 0) * ATTACHMENT_TOKENS;
    const room = Math.max(0, (limits.maxInputTokens - attachmentTokens) * CHARS_PER_TOKEN - input.system.length);
    const user = trimMaterials(input.user, room);
    const inputTokens = Math.ceil((input.system.length + user.length) / CHARS_PER_TOKEN) + attachmentTokens;
    return { system: input.system, user, inputTokens, roleCeiling: limits.maxOutputTokens };
  }

  /** Room left for a reply under the job budget, or undefined when no budget applies. */
  const budgetRoom = (prep: Prepared, left: number | undefined): number | undefined =>
    left === undefined ? undefined : left - prep.inputTokens;

  /** The smallest of the role ceiling, the target limit and the job's remaining room. */
  const replyCap = (prep: Prepared, target: Target, left: number | undefined): number =>
    Math.min(prep.roleCeiling, target.maxOutputTokens, budgetRoom(prep, left) ?? Number.POSITIVE_INFINITY);

  const overBudget = (prep: Prepared, left: number | undefined): GatewayError | undefined => {
    const room = budgetRoom(prep, left);
    return room !== undefined && room < MIN_REPLY_TOKENS
      ? { code: "over_budget", message: "the job's remaining token budget cannot hold a reply" }
      : undefined;
  };

  function providerRequest(
    input: CallInput<z.ZodType>,
    target: Target,
    schema: ReturnType<typeof jsonSchemaOf>,
    prep: Prepared,
    left: number | undefined,
  ): ProviderRequest {
    return {
      model: target.model,
      system: prep.system,
      user: prep.user,
      ...(input.attachments && input.attachments.length > 0 && { attachments: input.attachments }),
      schemaName: schema.schemaName,
      jsonSchema: schema.jsonSchema,
      timeoutMs: target.timeoutMs ?? defaultTimeout,
      maxOutputTokens: replyCap(prep, target, left),
      fetch: opts.fetch,
    };
  }

  type Failure = ProviderErrorKind | "invalid_json" | "schema_mismatch";

  /** Parses and validates model text against the schema. Detail has paths and codes only (messages can echo content). */
  function evaluate<T extends z.ZodType>(
    schema: T,
    content: string,
  ): { output: z.output<T> } | { failKind: Failure; detail: string } {
    let parsed: unknown;
    try {
      parsed = JSON.parse(content);
    } catch {
      return { failKind: "invalid_json", detail: "" };
    }
    const v = schema.safeParse(parsed);
    if (v.success) return { output: v.data };
    return {
      failKind: "schema_mismatch",
      detail: ":" + v.error.issues.map((i) => `${i.path.join(".")}/${i.code}`).slice(0, 5).join(","),
    };
  }

  const statusOf = (failKind: Failure): RunStatus =>
    failKind === "timeout"
      ? "timed_out"
      : failKind === "invalid_json" || failKind === "schema_mismatch"
        ? "invalid_output"
        : "failed";

  const exhaustedError = (tier: Tier): GatewayError => ({
    code: "exhausted",
    message: `every target for tier ${tier} is out of quota or credit`,
  });

  async function call<T extends z.ZodType>(input: CallInput<T>): Promise<CallResult<z.output<T>>> {
    const sel = select(input.tier, effectiveLevel(input.tier, input.role, input.thinkingLevel), needed(input, false), false, input.avoid);
    const runs: RunRecord[] = [];
    if (!sel.ok) return { ok: false, error: sel.error, runs };
    const prep = prepare(input);
    let left = input.budgetTokens;
    const schema = jsonSchemaOf(input);
    const meta = attachmentMeta(input.attachments);
    let exhausted = 0; // targets whose last failure was quota or billing

    for (const { target, provider } of sel.candidates) {
      for (let attempt = 0; attempt <= retries; attempt++) {
        const refused = overBudget(prep, left);
        if (refused) return { ok: false, error: refused, runs };
        if (!tryAcquire(target)) break;
        const started = now();
        const res = await provider.complete(providerRequest(input, target, schema, prep, left));
        const latencyMs = Math.max(0, now() - started);
        const base = {
          traceId: input.traceId,
          role: input.role,
          tier: input.tier,
          provider: target.provider,
          model: target.model,
          latencyMs,
          ...meta,
        };

        let failKind: Failure | undefined;
        let tokensIn = 0;
        let tokensOut = 0;
        let output: z.output<T> | undefined;
        let detail = "";
        if (res.ok) {
          tokensIn = res.tokensIn;
          tokensOut = res.tokensOut;
          if (left !== undefined) left -= tokensIn + tokensOut; // a retry must fit in what this attempt left
          const ev = evaluate(input.schema, res.content);
          if ("output" in ev) output = ev.output;
          else ({ failKind, detail } = ev);
        } else {
          failKind = res.kind;
          detail = res.status ? `:${String(res.status)}` : "";
          // Providers report no usage on failure: charge the estimated input so retries and failover stay bounded
          // (the total is bounded by estimates, not by billed tokens).
          if (left !== undefined) left -= prep.inputTokens;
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

        if (failKind === "exhausted") {
          recordExhausted(target);
          exhausted += 1;
        } else record(target, false);
        const wait = res.ok ? undefined : res.retryAfterMs;
        const run: RunRecord = {
          ...base,
          status: statusOf(failKind),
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
    if (!sel.blocked && exhausted === sel.candidates.length) return { ok: false, error: exhaustedError(input.tier), runs };
    return { ok: false, error: { code: "all_failed", message: `all targets failed for tier ${input.tier}` }, runs };
  }

  function stream<T extends z.ZodType>(input: CallInput<T>): GatewayStream<z.output<T>> {
    let settle!: (r: CallResult<z.output<T>>) => void;
    const result = new Promise<CallResult<z.output<T>>>((res) => {
      settle = res;
    });
    const runs: RunRecord[] = [];

    async function* deltas(): AsyncGenerator<string, void, void> {
      const st = { settled: false };
      const finish = (r: CallResult<z.output<T>>) => {
        st.settled = true;
        settle(r);
      };
      try {
        const sel = select(input.tier, effectiveLevel(input.tier, input.role, input.thinkingLevel), needed(input, true), true, input.avoid);
        if (!sel.ok) {
          finish({ ok: false, error: sel.error, runs });
          return;
        }
        const prep = prepare(input);
        let left = input.budgetTokens;
        const schema = jsonSchemaOf(input);
        const meta = attachmentMeta(input.attachments);
        let exhausted = 0;

        for (const { target, provider } of sel.candidates) {
          for (let attempt = 0; attempt <= retries; attempt++) {
            const refused = overBudget(prep, left);
            if (refused) {
              finish({ ok: false, error: refused, runs });
              return;
            }
            if (!tryAcquire(target)) break;
            const started = now();
            let emitted = false;
            let text = "";
            let tokensIn = 0;
            let tokensOut = 0;
            let failKind: Failure | undefined;
            let detail = "";
            let wait: number | undefined;
            let completed = false;
            let drained = false;
            const gen = (provider.stream as NonNullable<Provider["stream"]>)(providerRequest(input, target, schema, prep, left));
            try {
              for await (const ev of gen) {
                if (ev.type === "delta") {
                  emitted = true;
                  text += ev.text;
                  yield ev.text;
                } else if (ev.type === "done") {
                  tokensIn = ev.tokensIn;
                  tokensOut = ev.tokensOut;
                  if (left !== undefined) left -= tokensIn + tokensOut;
                  completed = true;
                } else {
                  failKind = ev.kind;
                  detail = ev.status ? `:${String(ev.status)}` : "";
                  wait = ev.retryAfterMs;
                }
              }
              drained = true;
            } finally {
              if (!drained && !st.settled && !completed && failKind === undefined) {
                // consumer stopped early: release any half-open trial slot without counting a failure
                h(target).trial = false;
                // the provider call was made and billed, so it still gets a record (persisted and counted by callers)
                const aborted: RunRecord = {
                  traceId: input.traceId,
                  role: input.role,
                  tier: input.tier,
                  provider: target.provider,
                  model: target.model,
                  latencyMs: Math.max(0, now() - started),
                  ...meta,
                  status: "failed",
                  tokensIn,
                  tokensOut,
                  costEstimate: cost(target, tokensIn, tokensOut),
                  error: "aborted",
                };
                runs.push(aborted);
                emit(aborted);
              }
              await gen.return();
            }
            if (!completed && failKind === undefined) failKind = "network";
            // No usage on a failed stream: charge the estimated input (the total is bounded by estimates).
            if (!completed && left !== undefined) left -= prep.inputTokens;
            const base = {
              traceId: input.traceId,
              role: input.role,
              tier: input.tier,
              provider: target.provider,
              model: target.model,
              latencyMs: Math.max(0, now() - started),
              ...meta,
            };
            if (completed) {
              const ev = evaluate(input.schema, text);
              if ("output" in ev) {
                record(target, true);
                const run: RunRecord = {
                  ...base,
                  status: "succeeded",
                  tokensIn,
                  tokensOut,
                  costEstimate: cost(target, tokensIn, tokensOut),
                };
                emit(run);
                finish({ ok: true, output: ev.output, run });
                return;
              }
              failKind = ev.failKind;
              detail = ev.detail;
            }
            if (failKind === "exhausted") {
              recordExhausted(target);
              exhausted += 1;
            } else record(target, false);
            const run: RunRecord = {
              ...base,
              status: statusOf(failKind as Failure),
              tokensIn,
              tokensOut,
              costEstimate: cost(target, tokensIn, tokensOut),
              error: (emitted && !completed ? "stream_interrupted:" : "") + String(failKind) + detail,
              ...(wait === undefined ? {} : { retryAfterMs: wait }),
            };
            runs.push(run);
            emit(run);
            if (emitted) {
              // Deltas are already with the caller: no failover, surface the error.
              const message = `stream failed after first delta in tier ${input.tier}`;
              finish({ ok: false, error: { code: "stream_failed", message }, runs });
              throw new GatewayStreamError(message, runs);
            }
            if (failKind !== "timeout" && failKind !== "http_5xx") break;
          }
        }
        finish({
          ok: false,
          error:
            !sel.blocked && exhausted === sel.candidates.length
              ? exhaustedError(input.tier)
              : { code: "all_failed", message: `all targets failed for tier ${input.tier}` },
          runs,
        });
      } finally {
        if (!st.settled) {
          finish({ ok: false, error: { code: "stream_failed", message: "stream closed by consumer" }, runs });
        }
      }
    }

    return { deltas: deltas(), result };
  }

  return { call, stream };
}

export type Gateway = ReturnType<typeof createGateway>;
