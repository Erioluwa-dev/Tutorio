import type { GatewayConfig } from "./config";

// Verified 2026-10-09 against the Gemini free tier with a live key: the 2.5 series is
// retired for new keys and gemini-3.1-pro-preview has a free-tier limit of 0, so the
// highest working models are gemini-3.8-flash (standard/reasoning) and
// gemini-3.5-flash-lite (fast). OpenRouter entries stay as placeholders (no key configured).
export const defaultConfig: GatewayConfig = {
  tiers: {
    fast: {
      strategy: "rotate",
      targets: [
        { provider: "gemini", model: "gemini-3.5-flash-lite", timeoutMs: 15_000 },
        { provider: "openrouter", model: "TODO-choose-after-benchmark-fast-b", timeoutMs: 15_000 },
      ],
    },
    standard: {
      targets: [
        { provider: "openrouter", model: "TODO-choose-after-benchmark-standard-a" },
        { provider: "gemini", model: "gemini-3.8-flash" },
      ],
    },
    reasoning: {
      targets: [
        { provider: "openrouter", model: "TODO-choose-after-benchmark-reasoning-a", timeoutMs: 90_000 },
        { provider: "gemini", model: "gemini-3.8-flash", timeoutMs: 90_000 },
      ],
    },
  },
};
