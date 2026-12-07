import { describe, expect, test } from "bun:test";
import { z } from "zod";
import type { GatewayConfig, ProviderName } from "./config";
import { createGateway, type RunRecord } from "./gateway";
import { CLEANAPIS_URL, GEMINI_URL, OPENROUTER_URL, classifyHttpFailure, createDefaultProviders, type FetchLike } from "./provider";

/**
 * Fixture bodies are written from each provider's documented error shape and have NOT been captured from live accounts:
 * re-check them when a real quota error is seen (docs/MODEL_SELECTION_RUNBOOK.md, "Spending alerts").
 */
const FIXTURES = {
  openrouter402: { status: 402, body: { error: { code: 402, message: "Insufficient credits. This account never purchased credits." } } },
  openrouterDaily429: { status: 429, body: { error: { code: 429, message: "Rate limit exceeded: free-models-per-day. Add credits to unlock more." } } },
  openrouterRate429: { status: 429, body: { error: { code: 429, message: "Rate limit exceeded: too many requests per minute" } } },
  geminiQuota429: {
    status: 429,
    body: { error: { code: 429, status: "RESOURCE_EXHAUSTED", message: "You exceeded your current quota, please check your plan and billing details." } },
  },
  geminiPerMinute429: {
    status: 429,
    body: {
      error: {
        code: 429,
        status: "RESOURCE_EXHAUSTED",
        message: "You exceeded your current quota, please check your plan and billing details.",
        details: [{ violations: [{ quotaId: "GenerateRequestsPerMinutePerProjectPerModel-FreeTier" }] }],
      },
    },
  },
  openrouterCapacity429: { status: 429, body: { error: { code: 429, message: "Provider returned error: insufficient capacity, try again" } } },
  openai400: { status: 400, body: { error: { code: "insufficient_quota", message: "You exceeded your current quota" } } },
  billing403: { status: 403, body: { error: { code: 403, status: "PERMISSION_DENIED", message: "Billing is disabled for this project" } } },
  geminiPrecondition400: {
    status: 400,
    body: { error: { code: 400, status: "FAILED_PRECONDITION", message: "User location is not supported, or billing must be enabled for this project" } },
  },
  cleanapis402: { status: 402, body: { error: { message: "Payment required: balance is empty" } } },
  cleanapisQuota429: { status: 429, body: { error: { code: "insufficient_quota", message: "You have run out of credits" } } },
  cleanapisPlain429: { status: 429, body: { error: { message: "Too many requests" } } },
} as const;

const schema = z.object({ answer: z.string() });
const reply = (f: { status: number; body: unknown }) => () => new Response(JSON.stringify(f.body), { status: f.status });

function config(): GatewayConfig {
  const t = (provider: ProviderName, model: string) => ({ provider, family: provider, model, timeoutMs: 50, maxOutputTokens: 1000, capabilities: { streaming: true } });
  return {
    tiers: {
      fast: { targets: [t("openrouter", "m-or"), t("gemini", "m-gem"), t("cleanapis", "m-clean")] },
      standard: { targets: [] },
      reasoning: { targets: [] },
      verifier: { targets: [] },
    },
  };
}

function setup(handlers: Record<string, () => Response>, failureThreshold?: number) {
  const calls: string[] = [];
  const f: FetchLike = (url) => {
    calls.push(url);
    const h = handlers[url];
    if (h === undefined) return Promise.reject(new Error("no handler"));
    return Promise.resolve(h());
  };
  const runs: RunRecord[] = [];
  const clock = { t: 0 };
  const gw = createGateway({
    config: failureThreshold === undefined ? config() : { ...config(), failureThreshold },
    providers: createDefaultProviders({ OPENROUTER_API_KEY: "k", GEMINI_API_KEY: "k", CLEANAPIS_API_KEY: "k" }),
    fetch: f,
    now: () => clock.t,
    onRun: (r) => runs.push(r),
  });
  return { gw, calls, runs, clock };
}
const input = { tier: "fast", role: "tutor.reply", system: "s", user: "u", schema, traceId: "t" } as const;
const good = () => new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify({ answer: "hi" }) } }], usage: { prompt_tokens: 1, completion_tokens: 1 } }));

describe("classifyHttpFailure", () => {
  const kind = (f: { status: number; body: unknown }) => classifyHttpFailure(f.status, JSON.stringify(f.body));
  test("OpenRouter: 402 and a daily cap are exhausted; a per-minute 429 is transient", () => {
    expect(kind(FIXTURES.openrouter402)).toBe("exhausted");
    expect(kind(FIXTURES.openrouterDaily429)).toBe("exhausted");
    expect(kind(FIXTURES.openrouterRate429)).toBe("http_429");
  });
  test("Gemini: a quota or billing 429 is exhausted; a per-minute quota 429 is transient", () => {
    expect(kind(FIXTURES.geminiQuota429)).toBe("exhausted");
    expect(kind(FIXTURES.geminiPerMinute429)).toBe("http_429");
  });
  test("CleanAPIs: 402 and an insufficient_quota code are exhausted; a plain 429 is transient", () => {
    expect(kind(FIXTURES.cleanapis402)).toBe("exhausted");
    expect(kind(FIXTURES.cleanapisQuota429)).toBe("exhausted");
    expect(kind(FIXTURES.cleanapisPlain429)).toBe("http_429");
  });
  test("a 429 saying insufficient capacity stays transient", () => {
    expect(kind(FIXTURES.openrouterCapacity429)).toBe("http_429");
  });
  test("a 400, 401 or 403 with an explicit billing error is exhausted", () => {
    expect(kind(FIXTURES.openai400)).toBe("exhausted");
    expect(kind(FIXTURES.billing403)).toBe("exhausted");
    expect(kind({ status: 401, body: { error: { code: "insufficient_quota" } } })).toBe("exhausted");
    expect(kind(FIXTURES.geminiPrecondition400)).toBe("exhausted");
  });
  test("other statuses keep their kind, and an unreadable body never makes a 429 exhausted", () => {
    expect(classifyHttpFailure(500, "quota")).toBe("http_5xx");
    expect(classifyHttpFailure(400, "billing")).toBe("http_4xx");
    expect(classifyHttpFailure(429, "")).toBe("http_429");
    expect(classifyHttpFailure(429, "not json: quota")).toBe("exhausted");
  });
});

describe("gateway exhausted", () => {
  test("every target out of quota or money gives code exhausted, with one record per target and no retry", async () => {
    const { gw, runs, calls } = setup({
      [OPENROUTER_URL]: reply(FIXTURES.openrouter402),
      [GEMINI_URL]: reply(FIXTURES.geminiQuota429),
      [CLEANAPIS_URL]: reply(FIXTURES.cleanapis402),
    });
    const r = await gw.call(input);
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.error.code).toBe("exhausted");
    expect(r.runs.map((x) => x.error)).toEqual(["exhausted:402", "exhausted:429", "exhausted:402"]);
    expect(calls).toHaveLength(3);
    expect(runs).toHaveLength(3);
    expect(JSON.stringify(r.runs)).not.toContain("credits");
  });

  test("one transient failure among exhausted targets stays all_failed", async () => {
    const { gw } = setup({
      [OPENROUTER_URL]: reply(FIXTURES.openrouter402),
      [GEMINI_URL]: reply(FIXTURES.geminiPerMinute429),
      [CLEANAPIS_URL]: reply(FIXTURES.cleanapis402),
    });
    const r = await gw.call(input);
    expect(r.ok ? "ok" : r.error.code).toBe("all_failed");
  });

  test("an exhausted target next to an open circuit on another is all_failed, not exhausted", async () => {
    const { gw, clock } = setup(
      {
        [OPENROUTER_URL]: () => new Response("boom", { status: 500 }),
        [GEMINI_URL]: reply(FIXTURES.geminiQuota429),
        [CLEANAPIS_URL]: good,
      },
      1,
    );
    expect((await gw.call({ ...input, avoid: [{ provider: "gemini" }] })).ok).toBe(true); // openrouter fails and its circuit opens; cleanapis answers
    clock.t = 30_000;
    const r = await gw.call({ ...input, avoid: [{ provider: "cleanapis" }] }); // only gemini is left to try, and it is out of quota
    expect(r.ok ? "ok" : r.error.code).toBe("all_failed");
  });

  test("a plain rate limit on every target is all_failed, not exhausted", async () => {
    const { gw } = setup({
      [OPENROUTER_URL]: reply(FIXTURES.openrouterRate429),
      [GEMINI_URL]: reply(FIXTURES.geminiPerMinute429),
      [CLEANAPIS_URL]: reply(FIXTURES.cleanapisPlain429),
    });
    const r = await gw.call(input);
    expect(r.ok ? "ok" : r.error.code).toBe("all_failed");
  });

  test("an exhausted target is skipped while it cools down, the tier reports exhausted without a call, and it recovers", async () => {
    let money = false;
    const { gw, calls, clock } = setup({
      [OPENROUTER_URL]: () => (money ? good() : reply(FIXTURES.openrouter402)()),
      [GEMINI_URL]: reply(FIXTURES.geminiQuota429),
      [CLEANAPIS_URL]: reply(FIXTURES.cleanapis402),
    });
    expect((await gw.call(input)).ok).toBe(false);
    const before = calls.length;
    const again = await gw.call(input);
    expect(again.ok ? "ok" : again.error.code).toBe("exhausted");
    expect(calls).toHaveLength(before); // still cooling: no provider was called
    money = true;
    clock.t += 10 * 60_000;
    const back = await gw.call(input);
    expect(back.ok).toBe(true);
  });

  test("a healthy target after an exhausted one still answers", async () => {
    const { gw } = setup({
      [OPENROUTER_URL]: reply(FIXTURES.openrouter402),
      [GEMINI_URL]: good,
      [CLEANAPIS_URL]: good,
    });
    const r = await gw.call(input);
    expect(r.ok && r.run.provider).toBe("gemini");
  });

  test("streaming reports exhausted the same way", async () => {
    const { gw } = setup({
      [OPENROUTER_URL]: reply(FIXTURES.openrouter402),
      [GEMINI_URL]: reply(FIXTURES.geminiQuota429),
      [CLEANAPIS_URL]: reply(FIXTURES.cleanapis402),
    });
    const s = gw.stream(input);
    for await (const delta of s.deltas) expect(delta).toBe("never");
    const r = await s.result;
    expect(r.ok ? "ok" : r.error.code).toBe("exhausted");
  });
});
