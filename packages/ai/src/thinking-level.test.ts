import { describe, expect, test } from "bun:test";
import { z } from "zod";
import { LEVEL_ROLES, effectiveLevel, parseThinkingLevel, validateConfig, type GatewayConfig, type TierConfig } from "./config";
import { defaultConfig } from "./default-config";
import { createGateway } from "./gateway";
import type { FetchLike } from "./provider";
import { createDefaultProviders } from "./provider";

const schema = z.object({ answer: z.string() });
const env = { OPENROUTER_API_KEY: "or-key", GEMINI_API_KEY: "gem-key", CLEANAPIS_API_KEY: "ca-key" };

const target = (id: string, provider: "openrouter" | "gemini" | "cleanapis", family: string) => ({
  id,
  provider,
  model: id,
  family,
  maxOutputTokens: 1000,
});

/** Standard has a cheap and a capable gemini target; the verifier is a different family. */
function config(over: { standard?: Partial<TierConfig>; verifier?: Partial<TierConfig> } = {}): GatewayConfig {
  const cheap = target("cheap", "gemini", "gemini");
  const strong = target("strong", "gemini", "gemini");
  return {
    tiers: {
      fast: { targets: [] },
      reasoning: { targets: [] },
      standard: {
        targets: [cheap, strong],
        orders: { low: ["cheap", "strong"], auto: ["cheap", "strong"], high: ["strong", "cheap"] },
        ...over.standard,
      },
      verifier: { targets: [target("checker", "cleanapis", "deepseek"), target("backup", "openrouter", "llama")], ...over.verifier },
    },
  };
}

function setup(cfg: GatewayConfig) {
  const models: string[] = [];
  const f: FetchLike = (_url, init) => {
    const body = JSON.parse(init.body as string) as { model: string };
    models.push(body.model);
    return Promise.resolve(new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify({ answer: "hi" }) } }], usage: { prompt_tokens: 1, completion_tokens: 1 } })));
  };
  const gw = createGateway({ config: cfg, providers: createDefaultProviders(env), fetch: f });
  return { gw, models };
}
const call = (tier: "standard" | "verifier", role: string, thinkingLevel?: "low" | "auto" | "high") =>
  ({ tier, role, system: "s", user: "u", schema, traceId: "t", ...(thinkingLevel === undefined ? {} : { thinkingLevel }) }) as const;

describe("thinking level picks the model order inside a tier", () => {
  test("low, auto and high start on their own first target; no level means auto", async () => {
    const { gw, models } = setup(config());
    await gw.call(call("standard", "examiner", "low"));
    await gw.call(call("standard", "examiner", "high"));
    await gw.call(call("standard", "examiner", "auto"));
    await gw.call(call("standard", "examiner"));
    expect(models).toEqual(["cheap", "strong", "cheap", "cheap"]);
  });

  test("a tier with no orders keeps its target order on every level", async () => {
    const cfg = config();
    const { orders: _drop, ...bare } = cfg.tiers.standard;
    const { gw, models } = setup({ ...cfg, tiers: { ...cfg.tiers, standard: bare } });
    await gw.call(call("standard", "examiner", "high"));
    expect(models).toEqual(["cheap"]);
  });

  test("targets left out of an order are not tried on that level", async () => {
    const { gw, models } = setup(config({ standard: { orders: { low: ["cheap"], auto: ["cheap", "strong"], high: ["strong"] } } }));
    await gw.call(call("standard", "examiner", "high"));
    expect(models).toEqual(["strong"]);
  });
});

describe("checking ignores the level", () => {
  test("verifier tier uses its own order whatever the level", async () => {
    const { gw, models } = setup(config());
    for (const level of ["low", "auto", "high"] as const) await gw.call(call("verifier", "solver", level));
    expect(models).toEqual(["checker", "checker", "checker"]);
  });

  test("grading roles on the standard tier use the auto order on every level", async () => {
    const { gw, models } = setup(config());
    expect(LEVEL_ROLES.has("evaluator")).toBe(false);
    for (const role of ["evaluator", "entailment_judge", "teaching.rubric_judge", "markscheme.extract", "working.transcribe", "some.new_role"]) await gw.call(call("standard", role, "high"));
    expect(models).toEqual(["cheap", "cheap", "cheap", "cheap", "cheap", "cheap"]);
  });

  test("only listed roles honour the level, and never on the verifier tier", () => {
    expect(effectiveLevel("standard", "examiner", "high")).toBe("high");
    expect(effectiveLevel("standard", "tutor.socratic", "low")).toBe("low");
    expect(effectiveLevel("standard", "unlisted", "high")).toBe("auto");
    expect(effectiveLevel("verifier", "examiner", "high")).toBe("auto");
  });

  test("a verifier tier that lists orders is rejected, since they would never apply", () => {
    expect(() => { validateConfig(config({ verifier: { orders: { low: ["checker"], auto: ["checker"], high: ["checker"] } } })); }).toThrow(/verifier/);
  });
});

describe("config validation at load", () => {
  test("createGateway throws when an order names a target the tier does not have", () => {
    expect(() => setup(config({ standard: { orders: { low: ["cheap"], auto: ["cheap", "strong"], high: ["ghost"] } } }))).toThrow(/ghost/);
  });

  test("orders must list every level, with no repeats and no empty list", () => {
    expect(() => { validateConfig(config({ standard: { orders: { low: [], auto: ["cheap"], high: ["strong"] } } })); }).toThrow(/low/);
    expect(() => { validateConfig(config({ standard: { orders: { low: ["cheap", "cheap"], auto: ["cheap"], high: ["strong"] } } })); }).toThrow(/cheap/);
  });

  test("auto must be today's order (every target, in config order)", () => {
    expect(() => { validateConfig(config({ standard: { orders: { low: ["cheap"], auto: ["strong", "cheap"], high: ["strong"] } } })); }).toThrow(/auto/);
  });

  test("throws when the verifier's first target shares a family with the writer's first target on any level", () => {
    // Auto and low start on gemini "cheap"; the verifier is also gemini: rejected.
    const bad = config({ verifier: { targets: [target("checker", "gemini", "gemini")] } });
    expect(() => { validateConfig(bad); }).toThrow(/family/);
  });

  test("throws when only the high level shares the family", () => {
    const writerHigh = target("strong", "openrouter", "deepseek");
    const cfg = config({
      standard: {
        targets: [target("cheap", "gemini", "gemini"), writerHigh],
        orders: { low: ["cheap", "strong"], auto: ["cheap", "strong"], high: ["strong", "cheap"] },
      },
    });
    expect(() => { validateConfig(cfg); }).toThrow(/high/);
  });

  test("throws when a target has no family, instead of guessing one from the provider", () => {
    const { family: _drop, ...noFamily } = target("cheap", "gemini", "gemini");
    const bad = config({ standard: { targets: [noFamily as never, target("strong", "gemini", "gemini")] } });
    expect(() => { validateConfig(bad); }).toThrow(/no `family`/);
    const blank = config({ verifier: { targets: [{ ...target("checker", "cleanapis", "deepseek"), family: " " }] } });
    expect(() => { validateConfig(blank); }).toThrow(/no `family`/);
  });

  test("every target of the default config declares a family", () => {
    for (const tier of Object.values(defaultConfig.tiers)) for (const t of tier.targets) expect(t.family.length).toBeGreaterThan(0);
  });

  test("accepts a verifier of a different family on every level", () => {
    expect(() => { validateConfig(config()); }).not.toThrow();
  });

  test("the shipped default config is valid, its auto order is the target order, and the verifier differs from every writer start", () => {
    expect(() => { validateConfig(defaultConfig); }).not.toThrow();
    for (const tier of ["fast", "standard", "reasoning"] as const) {
      const t = defaultConfig.tiers[tier];
      expect(t.orders?.auto).toEqual(t.targets.map((x) => x.id ?? `${x.provider}/${x.model}`));
    }
  });
});

describe("parseThinkingLevel", () => {
  test("accepts the three levels and treats anything else as auto", () => {
    expect(parseThinkingLevel("low")).toBe("low");
    expect(parseThinkingLevel("high")).toBe("high");
    expect(parseThinkingLevel("auto")).toBe("auto");
    for (const bad of [undefined, null, "HIGH", "max", 3, {}]) expect(parseThinkingLevel(bad)).toBe("auto");
  });
});
