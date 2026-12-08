import type { GatewayConfig } from "./config";

// Verified 2026-10-09 against the Gemini free tier with a live key: the 2.5 series is
// retired for new keys and gemini-3.1-pro-preview has a free-tier limit of 0, so the
// highest working models are gemini-3.8-flash (standard/reasoning) and
// gemini-3.5-flash-lite (fast). The examiner's ~2.8k-token output took 88 s on gemini-3.8-flash, so the
// standard and reasoning timeouts leave headroom: a timeout counts as a failure and 3 of them open the circuit
// for every call to that model. gemini-3.8-flash was also erratic (a 13-token reply took 123 s), so the high-volume
// standard roles (examiner, solver, teacher, evaluator) start on flash-lite (7 s for the same Examiner call) and
// only fall back to 3.8-flash; the planner and escalations stay on the reasoning tier. OpenRouter entries stay as placeholders (no key configured).
// Every target carries maxOutputTokens (A-006): fast 4k, standard 8k, reasoning 12k, verifier 4k, each at or above the largest
// role ceiling that tier serves; the role ceilings in config.ts decide the real cap per call.
// Gemini flash models accept images and PDFs through the OpenAI-compatible endpoint and can stream.
//
// Thinking level (A-004, D-39): `orders` picks the order inside a tier. Auto is exactly the targets as listed. Low and High
// use only targets that passed the benchmark, so the TODO placeholders stay out of them until they are chosen. Low starts
// on the cheapest, High on the most capable. The verifier has no orders: checking ignores the level, and its first target
// (deepseek) must stay a different family from the writer's first target on every level (checked at load).
const LITE = "gemini/gemini-3.5-flash-lite";
const FLASH = "gemini/gemini-3.8-flash";
const GEMINI_FLASH = { imageInput: true, documentInput: true, streaming: true } as const;

export const defaultConfig: GatewayConfig = {
  tiers: {
    fast: {
      strategy: "rotate",
      orders: { low: [LITE], auto: [LITE, "openrouter/TODO-choose-after-benchmark-fast-b"], high: [LITE] },
      targets: [
        { provider: "gemini", family: "gemini", model: "gemini-3.5-flash-lite", timeoutMs: 15_000, maxOutputTokens: 4_000, capabilities: GEMINI_FLASH },
        { provider: "openrouter", family: "TODO-set-after-benchmark", model: "TODO-choose-after-benchmark-fast-b", timeoutMs: 15_000, maxOutputTokens: 4_000 },
      ],
    },
    standard: {
      orders: { low: [LITE, FLASH], auto: [LITE, "openrouter/TODO-choose-after-benchmark-standard-a", FLASH], high: [FLASH, LITE] },
      targets: [
        { provider: "gemini", family: "gemini", model: "gemini-3.5-flash-lite", timeoutMs: 60_000, maxOutputTokens: 8_000, capabilities: GEMINI_FLASH },
        { provider: "openrouter", family: "TODO-set-after-benchmark", model: "TODO-choose-after-benchmark-standard-a", timeoutMs: 120_000, maxOutputTokens: 8_000 },
        { provider: "gemini", family: "gemini", model: "gemini-3.8-flash", timeoutMs: 120_000, maxOutputTokens: 8_000, capabilities: GEMINI_FLASH },
      ],
    },
    // The Solver re-derives each key without seeing it. A different model family from the Examiner keeps the
    // two from making the same mistake; flash-lite is only a fallback when this provider is down.
    verifier: {
      targets: [
        { provider: "cleanapis", family: "deepseek", model: "deepseek-v4-flash-0731", timeoutMs: 90_000, maxOutputTokens: 4_000 },
        { provider: "gemini", family: "gemini", model: "gemini-3.5-flash-lite", timeoutMs: 60_000, maxOutputTokens: 4_000, capabilities: GEMINI_FLASH },
      ],
    },
    reasoning: {
      orders: { low: [LITE, FLASH], auto: ["openrouter/TODO-choose-after-benchmark-reasoning-a", FLASH, LITE], high: [FLASH, LITE] },
      targets: [
        { provider: "openrouter", family: "TODO-set-after-benchmark", model: "TODO-choose-after-benchmark-reasoning-a", timeoutMs: 150_000, maxOutputTokens: 12_000 },
        { provider: "gemini", family: "gemini", model: "gemini-3.8-flash", timeoutMs: 150_000, maxOutputTokens: 12_000, capabilities: GEMINI_FLASH },
        // Last resort: 3.8-flash returned 503/429 during the benchmark and, as the only target, took the tier down.
        { provider: "gemini", family: "gemini", model: "gemini-3.5-flash-lite", timeoutMs: 60_000, maxOutputTokens: 12_000, capabilities: GEMINI_FLASH },
      ],
    },
  },
};
