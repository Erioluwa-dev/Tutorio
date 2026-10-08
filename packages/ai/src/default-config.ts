import type { GatewayConfig } from "./config";

// TODO: choose after benchmark. All model ids below are placeholders, not recommendations.
export const defaultConfig: GatewayConfig = {
  tiers: {
    fast: {
      strategy: "rotate",
      targets: [
        { provider: "gemini", model: "TODO-choose-after-benchmark-fast-a", timeoutMs: 15_000 },
        { provider: "openrouter", model: "TODO-choose-after-benchmark-fast-b", timeoutMs: 15_000 },
      ],
    },
    standard: {
      targets: [
        { provider: "openrouter", model: "TODO-choose-after-benchmark-standard-a" },
        { provider: "gemini", model: "TODO-choose-after-benchmark-standard-b" },
      ],
    },
    reasoning: {
      targets: [
        { provider: "openrouter", model: "TODO-choose-after-benchmark-reasoning-a", timeoutMs: 90_000 },
        { provider: "gemini", model: "TODO-choose-after-benchmark-reasoning-b", timeoutMs: 90_000 },
      ],
    },
  },
};
