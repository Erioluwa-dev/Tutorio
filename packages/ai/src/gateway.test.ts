import { describe, expect, test } from "bun:test";
import { z } from "zod";
import { DEFAULT_ROLE_LIMITS, roleLimits, type GatewayConfig } from "./config";
import { createGateway, GatewayStreamError, type RunRecord } from "./gateway";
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
        { provider: "openrouter", family: "openrouter", model: "m-or", timeoutMs: 20, maxOutputTokens: 1000, inputCostPerMTok: 1, outputCostPerMTok: 2 },
        { provider: "gemini", family: "gemini", model: "m-gem", timeoutMs: 20, maxOutputTokens: 1000 },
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

  test("avoid skips a provider and falls through to the next target", async () => {
    const { gw, calls, runs } = setup({ [OPENROUTER_URL]: GOOD, [GEMINI_URL]: GOOD });
    const r = await gw.call({ ...input, avoid: [{ provider: "openrouter" }] });
    expect(r.ok && r.run.provider).toBe("gemini");
    expect(calls.map((c) => c.url)).toEqual([GEMINI_URL]);
    expect(runs.map((x) => x.provider)).toEqual(["gemini"]);
  });

  test("avoid with a model skips only that model of the provider", async () => {
    const base = cfg();
    const two: GatewayConfig = {
      ...base,
      tiers: {
        ...base.tiers,
        fast: { targets: [{ provider: "gemini", family: "gemini", model: "g-a", timeoutMs: 20, maxOutputTokens: 1000 }, { provider: "gemini", family: "gemini", model: "g-b", timeoutMs: 20, maxOutputTokens: 1000 }] },
      },
    };
    const { gw, calls } = setup({ [GEMINI_URL]: GOOD }, two);
    const r = await gw.call({ ...input, avoid: [{ provider: "gemini", model: "g-a" }] });
    expect(r.ok && r.run.model).toBe("g-b");
    expect(calls.map((c) => c.body.model)).toEqual(["g-b"]);
  });

  test("avoiding every target fails with no_targets and calls nothing", async () => {
    const { gw, calls, runs } = setup({ [OPENROUTER_URL]: GOOD, [GEMINI_URL]: GOOD });
    const r = await gw.call({ ...input, avoid: [{ provider: "openrouter" }, { provider: "gemini" }] });
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.error.code).toBe("no_targets");
      expect(r.runs).toEqual([]);
    }
    expect(calls).toHaveLength(0);
    expect(runs).toHaveLength(0);
  });

  test("avoid leaves health tracking unchanged", async () => {
    const { gw, calls, clock } = setup({ [OPENROUTER_URL]: status(400), [GEMINI_URL]: GOOD }, cfg({ failureThreshold: 2, cooldownMs: 1000 }));
    await gw.call(input);
    await gw.call(input); // openrouter is now down
    const orCalls = () => calls.filter((c) => c.url === OPENROUTER_URL).length;
    const gemCalls = () => calls.filter((c) => c.url === GEMINI_URL).length;
    expect(orCalls()).toBe(2);
    // Avoiding gemini leaves only openrouter, still cooling down: nothing is called and nothing is claimed.
    const r = await gw.call({ ...input, avoid: [{ provider: "gemini" }] });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error.code).toBe("no_targets");
    expect(orCalls()).toBe(2);
    // Calls that avoid openrouter neither count against it nor end its cooldown early.
    for (let i = 0; i < 3; i++) await gw.call({ ...input, avoid: [{ provider: "openrouter" }] });
    expect(orCalls()).toBe(2);
    expect(gemCalls()).toBe(5);
    clock.advance(1001);
    const trial = await gw.call(input); // the half-open trial still happens on schedule, fails, and gemini answers
    expect(orCalls()).toBe(3);
    expect(trial.ok && trial.run.provider).toBe("gemini");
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

const CAPS = { imageInput: true, documentInput: true, streaming: true };
const capCfg = (orCaps?: object, gemCaps?: object): GatewayConfig => {
  const base = cfg();
  return {
    ...base,
    tiers: {
      ...base.tiers,
      fast: {
        targets: [
          { provider: "openrouter", family: "openrouter", model: "m-or", timeoutMs: 50, maxOutputTokens: 1000, ...(orCaps && { capabilities: orCaps }) },
          { provider: "gemini", family: "gemini", model: "m-gem", timeoutMs: 50, maxOutputTokens: 1000, ...(gemCaps && { capabilities: gemCaps }) },
        ],
      },
    },
  };
};

describe("gateway avoid while streaming", () => {
  test("a stream that avoids every streaming target calls nothing", async () => {
    const { gw, calls } = setup({ [OPENROUTER_URL]: GOOD, [GEMINI_URL]: GOOD }, capCfg(CAPS, CAPS));
    const s = gw.stream({ ...input, avoid: [{ provider: "openrouter" }, { provider: "gemini" }] });
    for await (const delta of s.deltas) expect(delta).toBe("never");
    const r = await s.result;
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error.code).toBe("no_targets");
    expect(calls).toHaveLength(0);
  });
});

const IMG = { kind: "image", mimeType: "image/png", data: "QUJD" } as const;
const DOC = { kind: "document", mimeType: "application/pdf", data: "QUJDRA==", name: "n.pdf" } as const;
const rawBody = (c: { init: RequestInit }) =>
  JSON.parse(c.init.body as string) as { messages: { role: string; content: unknown }[]; stream?: boolean };

function sse(chunks: string[], opts: { failAfter?: boolean } = {}): Handler {
  return () => {
    const enc = new TextEncoder();
    let i = 0;
    return new Response(
      new ReadableStream<Uint8Array>({
        pull(ctl) {
          if (i < chunks.length) ctl.enqueue(enc.encode(must(chunks[i++])));
          else if (opts.failAfter) ctl.error(new Error("boom"));
          else ctl.close();
        },
      }),
    );
  };
}
const delta = (text: string) => `data: ${JSON.stringify({ choices: [{ delta: { content: text } }] })}\n\n`;
const usage = `data: ${JSON.stringify({ choices: [], usage: { prompt_tokens: 7, completion_tokens: 3 } })}\n\ndata: [DONE]\n\n`;

describe("attachments and capabilities", () => {
  test("text-only body is a plain string and unchanged", async () => {
    const { gw, calls } = setup({ [OPENROUTER_URL]: GOOD });
    await gw.call(input);
    const b = rawBody(must(calls[0]));
    expect(b.messages[1]).toEqual({ role: "user", content: "u" });
    expect(b.stream).toBeUndefined();
  });

  test("attachments serialize as content parts", async () => {
    const { gw, calls, runs } = setup({ [OPENROUTER_URL]: GOOD }, capCfg(CAPS));
    const r = await gw.call({ ...input, attachments: [IMG, DOC] });
    expect(r.ok).toBe(true);
    expect(rawBody(must(calls[0])).messages[1]?.content).toEqual([
      { type: "text", text: "u" },
      { type: "image_url", image_url: { url: "data:image/png;base64,QUJD" } },
      { type: "file", file: { filename: "n.pdf", file_data: "data:application/pdf;base64,QUJDRA==" } },
    ]);
    expect(must(runs[0]).attachments).toEqual({ count: 2, bytes: 7, mimeTypes: ["image/png", "application/pdf"] });
    expect(JSON.stringify(runs)).not.toContain("QUJD");
  });

  test("targets lacking a capability are skipped without breaker effects", async () => {
    const { gw, calls } = setup(
      { [OPENROUTER_URL]: GOOD, [GEMINI_URL]: GOOD },
      { ...capCfg(undefined, CAPS), failureThreshold: 1 },
    );
    for (let i = 0; i < 3; i++) {
      const r = await gw.call({ ...input, attachments: [IMG] });
      expect(r.ok && r.run.provider).toBe("gemini");
    }
    expect(calls.every((c) => c.url === GEMINI_URL)).toBe(true);
    const text = await gw.call(input); // openrouter still healthy for text-only
    expect(text.ok && text.run.provider).toBe("openrouter");
  });

  test("explicit needs are honoured", async () => {
    const { gw } = setup({ [OPENROUTER_URL]: GOOD, [GEMINI_URL]: GOOD }, capCfg({ imageInput: true }, CAPS));
    const r = await gw.call({ ...input, needs: ["documentInput"] });
    expect(r.ok && r.run.provider).toBe("gemini");
  });

  test("no qualifying target gives typed error and makes no request", async () => {
    const { gw, calls, runs } = setup(
      { [OPENROUTER_URL]: GOOD, [GEMINI_URL]: GOOD },
      capCfg({ streaming: true }, { imageInput: true }),
    );
    const r = await gw.call({ ...input, attachments: [DOC] });
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.error.code).toBe("no_capable_target");
      expect(r.error.missing).toEqual(["documentInput"]);
    }
    expect(calls).toHaveLength(0);
    expect(runs).toHaveLength(0);
  });

  test("default config flags gemini targets, not placeholders", async () => {
    const { defaultConfig } = await import("./default-config");
    for (const tier of Object.values(defaultConfig.tiers))
      for (const t of tier.targets) {
        if (t.provider === "gemini") expect(t.capabilities).toEqual(CAPS);
        else expect(t.capabilities).toBeUndefined();
      }
  });
});

describe("streaming", () => {
  const drain = async (s: AsyncGenerator<string, void, void>) => {
    const out: string[] = [];
    for await (const d of s) out.push(d);
    return out;
  };
  const sInput = { ...input, tier: "fast" } as const;

  test("yields deltas then validated result", async () => {
    const { gw, calls, runs } = setup(
      { [OPENROUTER_URL]: sse([delta('{"ans'), delta('wer":"hi"}'), usage]) },
      capCfg(CAPS),
    );
    const s = gw.stream(sInput);
    expect(await drain(s.deltas)).toEqual(['{"ans', 'wer":"hi"}']);
    const r = await s.result;
    expect(r.ok && r.output).toEqual({ answer: "hi" });
    if (r.ok) expect(r.run).toMatchObject({ status: "succeeded", tokensIn: 7, tokensOut: 3, provider: "openrouter" });
    expect(rawBody(must(calls[0])).stream).toBe(true);
    expect(runs).toHaveLength(1);
  });

  test("only streaming-capable targets are used; none gives typed error", async () => {
    const { gw, calls } = setup(
      { [OPENROUTER_URL]: GOOD, [GEMINI_URL]: sse([delta('{"answer":"g"}'), usage]) },
      capCfg(undefined, CAPS),
    );
    const s = gw.stream(sInput);
    await drain(s.deltas);
    const r = await s.result;
    expect(r.ok && r.run.provider).toBe("gemini");
    expect(calls.map((c) => c.url)).toEqual([GEMINI_URL]);
    const none = setup({}, capCfg());
    const s2 = none.gw.stream(sInput);
    await drain(s2.deltas);
    const r2 = await s2.result;
    expect(!r2.ok && r2.error.code).toBe("no_capable_target");
  });

  test("invalid final output throws and fails validation", async () => {
    const { gw, runs } = setup({ [OPENROUTER_URL]: sse([delta('{"wrong":1}'), usage]) }, capCfg(CAPS));
    const s = gw.stream(sInput);
    let threw = false;
    try {
      await drain(s.deltas);
    } catch {
      threw = true;
    }
    expect(threw).toBe(true);
    const r = await s.result;
    expect(r.ok).toBe(false);
    expect(must(runs[0]).status).toBe("invalid_output");
  });

  test("fails over before the first delta", async () => {
    const { gw, runs } = setup(
      { [OPENROUTER_URL]: status(400), [GEMINI_URL]: sse([delta('{"answer":"g"}'), usage]) },
      capCfg(CAPS, CAPS),
    );
    const s = gw.stream(sInput);
    expect(await drain(s.deltas)).toEqual(['{"answer":"g"}']);
    const r = await s.result;
    expect(r.ok && r.run.provider).toBe("gemini");
    expect(runs.map((x) => x.status)).toEqual(["failed", "succeeded"]);
  });

  test("error after first delta surfaces without failover", async () => {
    const { gw, calls, runs } = setup(
      { [OPENROUTER_URL]: sse([delta('{"ans')], { failAfter: true }), [GEMINI_URL]: GOOD },
      capCfg(CAPS, CAPS),
    );
    const s = gw.stream(sInput);
    const got: string[] = [];
    let err: unknown;
    try {
      for await (const d of s.deltas) got.push(d);
    } catch (e) {
      err = e;
    }
    expect(got).toEqual(['{"ans']);
    expect(err).toBeInstanceOf(GatewayStreamError);
    const r = await s.result;
    expect(!r.ok && r.error.code).toBe("stream_failed");
    expect(calls).toHaveLength(1);
    expect(must(runs[0]).error).toStartWith("stream_interrupted:");
  });

  test("early consumer exit settles result", async () => {
    const { gw, runs } = setup({ [OPENROUTER_URL]: sse([delta('{"a'), delta("b"), usage]) }, capCfg(CAPS));
    const s = gw.stream(sInput);
    for await (const _d of s.deltas) break;
    const r = await s.result;
    expect(!r.ok && r.error.code).toBe("stream_failed");
    // the in-flight provider call is still recorded so it is persisted and counted against the session budget
    expect(runs).toHaveLength(1);
    expect(runs[0]).toMatchObject({ status: "failed", error: "aborted", provider: "openrouter" });
    expect(!r.ok && r.runs).toHaveLength(1);
  });
});

describe("hard per-reply caps (A-006)", () => {
  const sentMax = (calls: { body: unknown }[]) => (calls[0]?.body as { max_tokens?: number }).max_tokens;
  const withTarget = (maxOutputTokens: number): GatewayConfig => ({
    ...cfg(),
    tiers: {
      ...cfg().tiers,
      fast: { targets: [{ provider: "openrouter", family: "openrouter", model: "m-or", timeoutMs: 50, maxOutputTokens }] },
    },
  });
  const known = "tutor.socratic";

  test("asks for the smaller of the role ceiling and the target limit", async () => {
    const ceiling = roleLimits(known).maxOutputTokens;
    const a = setup({ [OPENROUTER_URL]: GOOD }, withTarget(ceiling + 5000));
    await a.gw.call({ ...input, role: known });
    expect(sentMax(a.calls)).toBe(ceiling);
    const b = setup({ [OPENROUTER_URL]: GOOD }, withTarget(ceiling - 1));
    await b.gw.call({ ...input, role: known });
    expect(sentMax(b.calls)).toBe(ceiling - 1);
  });

  test("a role named like an inherited property gets the default limits", () => {
    for (const role of ["constructor", "toString", "__proto__", "hasOwnProperty"]) {
      expect(roleLimits(role)).toEqual(DEFAULT_ROLE_LIMITS);
    }
  });

  test("an unknown role gets the default ceiling, never an open one", async () => {
    const { gw, calls } = setup({ [OPENROUTER_URL]: GOOD }, withTarget(1_000_000));
    await gw.call({ ...input, role: "no.such.role" });
    expect(sentMax(calls)).toBe(roleLimits("no.such.role").maxOutputTokens);
  });

  test("the last call is capped by what is left of the job budget, so input plus output stays inside it", async () => {
    const { gw, calls } = setup({ [OPENROUTER_URL]: GOOD }, withTarget(100_000));
    const budgetTokens = 1_000;
    await gw.call({ ...input, role: known, budgetTokens });
    const max = sentMax(calls) ?? Number.POSITIVE_INFINITY;
    // the estimate of the input (system + user = 2 chars) is tiny here, but the reply may never exceed the room left
    expect(max).toBeLessThanOrEqual(budgetTokens);
    expect(max).toBeGreaterThan(0);
  });

  test("a budget with no room for a useful reply refuses before any provider is called", async () => {
    const { gw, calls } = setup({ [OPENROUTER_URL]: GOOD }, withTarget(100_000));
    const r = await gw.call({ ...input, role: known, budgetTokens: 10 });
    expect(!r.ok && r.error.code).toBe("over_budget");
    expect(calls).toHaveLength(0);
  });

  test("an over-long input is trimmed: instructions kept whole, materials cut, marker added", async () => {
    const limit = roleLimits(known).maxInputTokens;
    const system = "INSTRUCTIONS-KEEP-ME";
    const user = "HEAD" + "x".repeat(limit * 10) + "TAIL";
    const { gw, calls } = setup({ [OPENROUTER_URL]: GOOD }, withTarget(1000));
    await gw.call({ ...input, role: known, system, user });
    const body = calls[0]?.body as unknown as { messages: { role: string; content: string }[] };
    const sys = body.messages.find((m) => m.role === "system")?.content ?? "";
    const usr = body.messages.find((m) => m.role === "user")?.content ?? "";
    expect(sys).toContain(system);
    expect(usr.length).toBeLessThan(user.length);
    expect(usr.length + sys.length).toBeLessThanOrEqual(limit * 3);
    expect(usr).toStartWith("HEAD");
    expect(usr).toEndWith("TAIL");
    expect(usr).toContain("trimmed");
  });

  test("an input inside the limit is sent unchanged", async () => {
    const { gw, calls } = setup({ [OPENROUTER_URL]: GOOD }, withTarget(1000));
    await gw.call({ ...input, role: known, user: "short question" });
    const body = calls[0]?.body as unknown as { messages: { role: string; content: string }[] };
    expect(body.messages.find((m) => m.role === "user")?.content).toBe("short question");
  });

  test("trimming never leaves half an emoji at either cut", async () => {
    const lone = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;
    const limit = roleLimits(known).maxInputTokens;
    const room = limit * 3 - input.system.length;
    const keep = room - "\n[... trimmed to fit the input limit ...]\n".length;
    const head = Math.floor(keep / 2);
    const tail = keep - head;
    const total = room * 3;
    const sentUser = async (user: string): Promise<string> => {
      const { gw, calls } = setup({ [OPENROUTER_URL]: GOOD }, withTarget(1000));
      await gw.call({ ...input, role: known, user });
      const body = calls[0]?.body as unknown as { messages: { role: string; content: string }[] };
      return body.messages.find((m) => m.role === "user")?.content ?? "";
    };
    // the pair straddles the head cut (high surrogate is the last kept unit)
    const atHead = "a".repeat(head - 1) + "\u{1F600}" + "b".repeat(total - head - 1);
    // the pair straddles the tail cut (low surrogate is the first kept unit)
    const atTail = "a".repeat(total - tail - 1) + "\u{1F600}" + "b".repeat(tail - 1);
    for (const text of [atHead, atTail]) {
      expect(text.length).toBe(total);
      const sent = await sentUser(text);
      expect(sent).toContain("trimmed");
      expect(lone.test(sent)).toBe(false);
    }
  });

  test("a failed attempt with no usage still costs its estimated input, so failover gets a smaller reply", async () => {
    const two: GatewayConfig = {
      ...cfg(),
      tiers: {
        ...cfg().tiers,
        fast: {
          targets: [
            { provider: "openrouter", family: "openrouter", model: "m-or", timeoutMs: 50, maxOutputTokens: 1000 },
            { provider: "gemini", family: "gemini", model: "m-gem", timeoutMs: 50, maxOutputTokens: 1000 },
          ],
        },
      },
    };
    const t = setup({ [OPENROUTER_URL]: status(400), [GEMINI_URL]: GOOD }, two);
    // 900 chars of instructions is about 300 input tokens; the budget leaves room for 1000, then only 900
    const r = await t.gw.call({ ...input, role: known, system: "s".repeat(900), budgetTokens: 1500 });
    expect(r.ok).toBe(true);
    const sent = t.calls.map((c) => (c.body as unknown as { max_tokens?: number }).max_tokens ?? Number.POSITIVE_INFINITY);
    expect(sent).toHaveLength(2);
    expect(sent[1]).toBeLessThan(sent[0] ?? 0);
  });

  test("the streaming path is capped and trimmed the same way", async () => {
    const limit = roleLimits(known).maxInputTokens;
    const { f, calls } = fakeFetch({ [OPENROUTER_URL]: () => new Response("data: [DONE]\n\n") });
    const gw = createGateway({
      config: { ...withTarget(100_000), tiers: { ...withTarget(100_000).tiers, fast: { targets: [{ provider: "openrouter", family: "openrouter", model: "m-or", timeoutMs: 50, maxOutputTokens: 100_000, capabilities: { streaming: true } }] } } },
      providers: createDefaultProviders(env),
      fetch: f,
    });
    const s = gw.stream({ ...input, role: known, user: "y".repeat(limit * 10), budgetTokens: 20_000 });
    for await (const _d of s.deltas) break;
    await s.result;
    const body = calls[0]?.body as unknown as { max_tokens?: number; messages: { content: string }[] };
    expect(body.max_tokens).toBeLessThanOrEqual(20_000 - limit);
    expect((body.messages[1]?.content ?? "").length).toBeLessThan(limit * 10);
  });
});
