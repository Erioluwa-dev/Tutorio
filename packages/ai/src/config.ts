export type Tier = "fast" | "standard" | "reasoning";
export type ProviderName = "openrouter" | "gemini";

export interface Target {
  provider: ProviderName;
  model: string;
  timeoutMs?: number;
  inputCostPerMTok?: number;
  outputCostPerMTok?: number;
}

export interface TierConfig {
  /** Ordered failover list. */
  targets: Target[];
  /** "rotate" round-robins the starting target across healthy targets. Default "failover". */
  strategy?: "failover" | "rotate";
}

export interface GatewayConfig {
  tiers: Record<Tier, TierConfig>;
  /** Consecutive failures before a target is marked down. Default 3. */
  failureThreshold?: number;
  /** How long a down target is skipped. Default 60_000. */
  cooldownMs?: number;
  /** Extra attempts on the same target for timeout/5xx. Default 1. */
  retriesPerTarget?: number;
  /** Used when a target has no timeoutMs. Default 30_000. */
  defaultTimeoutMs?: number;
}
