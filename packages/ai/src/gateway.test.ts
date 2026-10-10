import { describe, expect, test } from "bun:test";
import { z } from "zod";
import type { GatewayConfig } from "./config";
import { createGateway, type RunRecord } from "./gateway";
import { createDefaultProviders, GEMINI_URL, OPENROUTER_URL, type FetchLike } from "./provider";

const schema = z.object({ answer: z.string() });
const okBody = (content: unknown, usage = { prompt_tokens: 1000, completion_tokens: 500 }) =>
  new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify(content) } }], usage }));
interface ReqBody {
  provider?: unknown;
  model: string;
  response_format: {
    type: string;
    json_schema: { name: string; strict: boolean; schema: { $schema?: unknown; properties: Record<string, unknown> } };
  };
}
function must<T>(v: T | undefined): T {
  if (v === undefined) throw new Error("expected value");
  return v;
}
const GOOD = () => okBody({ answer: "hi" });

type Handler = (url: string, init: RequestInit) => Response | Promise<Response>;
function fakeFetch(handlers: Record<string, Handler[] | Handler>) {
  const calls: { url: string; init: RequestInit; body: ReqBody }[] = [];
  const idx: Record<string, number> = {};
  const f: FetchLike = async (url, init) => {
    calls.push({ url, init, body: JSON.parse(init.body as string) as ReqBody });
    const h = handlers[url];
    if (!h) throw new Error("no handler");
    if (typeof h === "function") return h(url, init);
    const i = (idx[url] = (idx[url] ?? -1) + 1);
    return (h[Math.min(i, h.length - 1)] as Handler)(url, init);
  };
  return { f, calls };
}
const hang: Handler = (_u, init) =>
  new Promise((_res, rej) => {
    must(init.signal ?? undefined).addEventListener("abort", () => {
      rej(new Error("aborted"));
    });
  });
const status = (n: number): Handler => () => new Response("x", { status: n });
const env: Record<string, string | undefined> = { OPENROUTER_API_KEY: "or-key", GEMINI_API_KEY: "gem-key" };

const cfg = (over: Partial<GatewayConfig> = {}, strategy?: "rotate"): GatewayConfig => ({
  tiers: {
    fast: {
      ...(strategy ? { strategy } : {}),
      targets: [
        { provider: "openrouter", model: "m-or", timeoutMs: 20, inputCostPerMTok: 1, outputCostPerMTok: 2 },
        { provider: "gemini", model: "m-gem", timeoutMs: 20 },
      ],
    },
    standard: { targets: [] },
    reasoning: { targets: [] },
    verifier: { targets: [] },
  },
  ...over,
});
const input = { tier: "fast", role: "tutor.reply", system: "s", user: "u", schema, traceId: "t1" } as const;

function setup(handlers: Record<string, Handler[] | Handler>, config = cfg(), e: Record<string, string | undefined> = env) {
  const { f, calls } = fakeFetch(handlers);
  const runs: RunRecord[] = [];
  let t = 0;
  const clock = { advance: (ms: number) => (t += ms) };
  const gw = createGateway({
    config,
    providers: createDefaultProviders(e),
    fetch: f,
    now: () => t,
    onRun: (r) => runs.push(r),
  });
  return { gw, calls, runs, clock };
}

describe("gateway", () => {
  test("success with token and cost accounting", async () => {
    const { gw, runs } = setup({ [OPENROUTER_URL]: GOOD });
    const r = await gw.call(input);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.output).toEqual({ answer: "hi" });
    expect(r.run).toMatchObject({ status: "succeeded", provider: "openrouter", model: "m-or", tokensIn: 1000, tokensOut: 500, traceId: "t1", role: "tutor.reply", tier: "fast" });
    expect(r.run.costEstimate).toBeCloseTo(0.002);
    expect(runs).toHaveLength(1);
  });

  test("fails over on 500, timeout, invalid JSON, schema mismatch", async () => {
    const bad: [string, Handler, string][] = [
      ["500", status(500), "failed"],
      ["timeout", hang, "timed_out"],
      ["json", () => new Response(JSON.stringify({ choices: [{ message: { content: "not json" } }] })), "invalid_output"],
      ["schema", () => okBody({ wrong: 1 }), "invalid_output"],
    ];
    for (const [, h, st] of bad) {
      const { gw } = setup({ [OPENROUTER_URL]: h, [GEMINI_URL]: GOOD }, cfg({ retriesPerTarget: 0 }));
      const r = await gw.call(input);
      expect(r.ok).toBe(true);
      if (r.ok) expect(r.run.provider).toBe("gemini");
      // failed attempt is recorded via onRun; check separately
      const { gw: gw2, runs } = setup({ [OPENROUTER_URL]: h, [GEMINI_URL]: GOOD }, cfg({ retriesPerTarget: 0 }));
      await gw2.call(input);
      expect(must(runs[0]).status).toBe(st as RunRecord["status"]);
      expect(must(runs[1]).status).toBe("succeeded");
    }
  });

  test("429 and 4xx fail over without retry", async () => {
    for (const code of [429, 400]) {
      const { gw, calls } = setup({ [OPENROUTER_URL]: status(code), [GEMINI_URL]: GOOD });
      const r = await gw.call(input);
      expect(r.ok).toBe(true);
      expect(calls.filter((c) => c.url === OPENROUTER_URL)).toHaveLength(1);
    }
  });

  test("retries once on same target for 5xx, then succeeds", async () => {
    const { gw, calls } = setup({ [OPENROUTER_URL]: [status(503), GOOD], [GEMINI_URL]: GOOD });
    const r = await gw.call(input);
    expect(r.ok && r.run.provider).toBe("openrouter");
    expect(calls).toHaveLength(2);
  });

  test("retry once then failover", async () => {
    const { gw, calls, runs } = setup({ [OPENROUTER_URL]: status(500), [GEMINI_URL]: GOOD });
    const r = await gw.call(input);
    expect(r.ok && r.run.provider).toBe("gemini");
    expect(calls.map((c) => c.url)).toEqual([OPENROUTER_URL, OPENROUTER_URL, GEMINI_URL]);
    expect(runs.map((x) => x.status)).toEqual(["failed", "failed", "succeeded"]);
  });

  test("missing API key skips provider", async () => {
    const { gw, calls } = setup({ [OPENROUTER_URL]: GOOD, [GEMINI_URL]: GOOD }, cfg(), { GEMINI_API_KEY: "k" });
    const r = await gw.call(input);
    expect(r.ok && r.run.provider).toBe("gemini");
    expect(calls).toHaveLength(1);
    const none = setup({}, cfg(), {});
    const r2 = await none.gw.call(input);
    expect(r2.ok).toBe(false);
    if (!r2.ok) expect(r2.error.code).toBe("no_targets");
  });

  test("circuit opens after threshold, skipped in cooldown, half-open recovery", async () => {
    const orState: { fail: boolean } = { fail: true };
    const { gw, calls, clock } = setup(
      { [OPENROUTER_URL]: () => (orState.fail ? new Response("x", { status: 400 }) : GOOD()), [GEMINI_URL]: GOOD },
      cfg({ failureThreshold: 3, cooldownMs: 1000 }),
    );
    for (let i = 0; i < 3; i++) await gw.call(input);
    const orCalls = () => calls.filter((c) => c.url === OPENROUTER_URL).length;
    expect(orCalls()).toBe(3);
    await gw.call(input);
    expect(orCalls()).toBe(3); // skipped while down
    clock.advance(1001);
    orState.fail = false;
    const r = await gw.call(input); // half-open trial succeeds
    expect(r.ok && r.run.provider).toBe("openrouter");
    expect(orCalls()).toBe(4);
    await gw.call(input);
    expect(orCalls()).toBe(5); // closed again
  });

  test("half-open failure reopens circuit immediately", async () => {
    const { gw, calls, clock } = setup({ [OPENROUTER_URL]: status(400), [GEMINI_URL]: GOOD }, cfg({ failureThreshold: 2, cooldownMs: 1000 }));
    await gw.call(input);
    await gw.call(input);
    clock.advance(1001);
    await gw.call(input); // trial, fails
    await gw.call(input); // skipped
    expect(calls.filter((c) => c.url === OPENROUTER_URL)).toHaveLength(3);
  });

  test("rotate distributes starting targets and still fails over", async () => {
    const { gw, runs } = setup({ [OPENROUTER_URL]: GOOD, [GEMINI_URL]: GOOD }, cfg({}, "rotate"));
    const starts: string[] = [];
    for (let i = 0; i < 4; i++) {
      const r = await gw.call(input);
      if (r.ok) starts.push(r.run.provider);
    }
    expect(starts).toEqual(["openrouter", "gemini", "openrouter", "gemini"]);
    expect(runs).toHaveLength(4);

    const f = setup({ [OPENROUTER_URL]: status(400), [GEMINI_URL]: GOOD }, cfg({ failureThreshold: 100 }, "rotate"));
    for (let i = 0; i < 2; i++) {
      const r = await f.gw.call(input);
      expect(r.ok && r.run.provider).toBe("gemini");
    }
  });

  test("all targets down returns ok:false with runs", async () => {
    const { gw } = setup({ [OPENROUTER_URL]: status(400), [GEMINI_URL]: status(400) });
    const r = await gw.call(input);
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.error.code).toBe("all_failed");
      expect(r.runs).toHaveLength(2);
      expect(r.runs.every((x) => x.status === "failed" && x.traceId === "t1")).toBe(true);
    }
  });

  test("OpenRouter body has data_collection deny and json_schema response_format", async () => {
    const { gw, calls } = setup({ [OPENROUTER_URL]: GOOD });
    await gw.call(input);
    const c = must(calls[0]);
    expect(c.body.provider).toEqual({ data_collection: "deny" });
    expect(c.body.model).toBe("m-or");
    expect(c.body.response_format.type).toBe("json_schema");
    expect(c.body.response_format.json_schema.strict).toBe(true);
    expect(c.body.response_format.json_schema.name).toBe("tutor_reply");
    expect(c.body.response_format.json_schema.schema.properties.answer).toBeDefined();
    expect(c.body.response_format.json_schema.schema.$schema).toBeUndefined();
  });

  test("Gemini uses its URL and Bearer key, no OpenRouter fields", async () => {
    const { gw, calls } = setup({ [OPENROUTER_URL]: status(400), [GEMINI_URL]: GOOD });
    await gw.call(input);
    const g = must(calls.find((c) => c.url === GEMINI_URL));
    expect((g.init.headers as Record<string, string>).authorization).toBe("Bearer gem-key");
    expect(g.body.provider).toBeUndefined();
  });

  test("runs and errors never contain prompt or answer content", async () => {
    const { gw, runs } = setup({ [OPENROUTER_URL]: () => okBody({ answer: 5 }), [GEMINI_URL]: status(400) });
    const r = await gw.call({ ...input, user: "SECRET-STUDENT-TEXT" });
    expect(JSON.stringify([r, runs])).not.toContain("SECRET-STUDENT-TEXT");
  });
});
