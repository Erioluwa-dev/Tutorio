export type Tier = "fast" | "standard" | "reasoning" | "verifier";
export type ProviderName = "openrouter" | "gemini" | "cleanapis";

/** What a target's model can do beyond plain text in / JSON out. Absent means unsupported. */
export interface TargetCapabilities {
  imageInput?: boolean;
  documentInput?: boolean;
  streaming?: boolean;
}
export type Capability = keyof TargetCapabilities;

export interface Target {
  provider: ProviderName;
  model: string;
  timeoutMs?: number;
  /** The most this model may be asked to write in one reply. Required (A-006): a request never goes out without a cap. */
  maxOutputTokens: number;
  inputCostPerMTok?: number;
  outputCostPerMTok?: number;
  capabilities?: TargetCapabilities;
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

/**
 * Student credits per 1,000 tokens, by tier (D-39, A-007). The only place the weights live, until real prices are set.
 * Unit: 1 credit = 1,000 tokens on `fast`. `verifier` has no weight in the plan; it is set equal to `standard` so
 * checking is priced, not free ("checking is part of the job's price").
 */
// verifier is not in the plan's list of weights; 4 (same as standard) was chosen so that checking isn't free.
export const TIER_CREDIT_WEIGHT: Readonly<Record<Tier, number>> = { fast: 1, standard: 4, reasoning: 12, verifier: 4 };

/** credits = ceil(tokens / 1000 × weight), counting input and output tokens together. */
export function creditsFor(tier: Tier, tokens: number): number {
  if (!Number.isFinite(tokens) || tokens < 0) throw new Error(`creditsFor: tokens must be a finite number of 0 or more, got ${String(tokens)}`);
  // Multiply before dividing so whole token counts never pick up floating-point error before the ceiling.
  return Math.ceil((tokens * TIER_CREDIT_WEIGHT[tier]) / 1_000);
}

export interface RoleLimits {
  /** Most reply tokens this role may ask for; the gateway also respects the target's own limit and the job's remaining budget. */
  maxOutputTokens: number;
  /** Most input tokens (system + user, estimated) sent for this role; the user text (the materials) is trimmed to fit. */
  maxInputTokens: number;
}

/**
 * The gateway has no tokenizer, so input size is estimated as characters / 3. Real text runs about 3.5 to 4 characters
 * per token, so this over-counts and trimming and budget checks err on the safe side.
 */
export const CHARS_PER_TOKEN = 3;
/** Estimate for one attachment (image or document page set), whose real token cost the gateway cannot see. */
export const ATTACHMENT_TOKENS = 2_000;
/** A reply smaller than this cannot hold a valid structured answer, so a call with less room is refused, not sent. */
export const MIN_REPLY_TOKENS = 200;

/**
 * One table of per-role limits (D-39, A-006). Ceilings are set from the size of each role's schema and the largest
 * replies seen in the benchmark; input limits from what the prompt builders put in (a lesson and its materials, one
 * question and its answer, or a window of an uploaded paper). Values are deliberately a little above normal use so
 * a limit only bites on a runaway reply or an oversized paste. Roles are the strings the learning package sends.
 */
export const ROLE_LIMITS: Readonly<Record<string, RoleLimits>> = {
  // Teaching: short prose plus a small structure.
  "teacher.explain": { maxOutputTokens: 2_000, maxInputTokens: 12_000 },
  "teacher.explain_worked": { maxOutputTokens: 2_500, maxInputTokens: 12_000 },
  "teacher.reteach": { maxOutputTokens: 2_000, maxInputTokens: 12_000 },
  "teacher.hint": { maxOutputTokens: 600, maxInputTokens: 8_000 },
  "teacher.notes": { maxOutputTokens: 6_000, maxInputTokens: 24_000 },
  "notes.sheet": { maxOutputTokens: 4_000, maxInputTokens: 24_000 },
  "tutor.socratic": { maxOutputTokens: 1_500, maxInputTokens: 12_000 },
  // Grading and diagnosis: verdicts and a few sentences.
  evaluator: { maxOutputTokens: 1_500, maxInputTokens: 8_000 },
  error_analyzer: { maxOutputTokens: 1_000, maxInputTokens: 8_000 },
  entailment_judge: { maxOutputTokens: 800, maxInputTokens: 8_000 },
  "teaching.rubric_judge": { maxOutputTokens: 1_500, maxInputTokens: 12_000 },
  "tutor.sycophancy_judge": { maxOutputTokens: 1_500, maxInputTokens: 12_000 },
  // Generation: the biggest replies (a batch of questions was ~2.8k tokens in the benchmark).
  planner: { maxOutputTokens: 6_000, maxInputTokens: 24_000 },
  examiner: { maxOutputTokens: 8_000, maxInputTokens: 16_000 },
  template_author: { maxOutputTokens: 4_000, maxInputTokens: 12_000 },
  fact_examiner: { maxOutputTokens: 4_000, maxInputTokens: 12_000 },
  "module.planner": { maxOutputTokens: 4_000, maxInputTokens: 24_000 },
  "module.linker": { maxOutputTokens: 2_000, maxInputTokens: 12_000 },
  // Independent solves and key checks: the verifier targets cap at 4k.
  solver: { maxOutputTokens: 4_000, maxInputTokens: 12_000 },
  "key.solve": { maxOutputTokens: 4_000, maxInputTokens: 12_000 },
  "key.formalizer": { maxOutputTokens: 3_000, maxInputTokens: 12_000 },
  "key.marking_points": { maxOutputTokens: 3_000, maxInputTokens: 12_000 },
  key_reviewer: { maxOutputTokens: 2_000, maxInputTokens: 12_000 },
  "markscheme.extract": { maxOutputTokens: 6_000, maxInputTokens: 24_000 },
  "audit.verifier": { maxOutputTokens: 4_000, maxInputTokens: 12_000 },
  // Uploaded material: transcription and extraction copy their input, so the reply is as long as the input window.
  "material.transcribe": { maxOutputTokens: 8_000, maxInputTokens: 32_000 },
  "material.map": { maxOutputTokens: 4_000, maxInputTokens: 32_000 },
  "working.transcribe": { maxOutputTokens: 3_000, maxInputTokens: 8_000 },
  "timetable.extract": { maxOutputTokens: 4_000, maxInputTokens: 16_000 },
  "past_paper.extract": { maxOutputTokens: 8_000, maxInputTokens: 32_000 },
  "past.explain": { maxOutputTokens: 2_000, maxInputTokens: 12_000 },
  // Assignments.
  "assignment.hint": { maxOutputTokens: 800, maxInputTokens: 12_000 },
  "assignment.draft_feedback": { maxOutputTokens: 2_500, maxInputTokens: 16_000 },
  "assignment.worked_solution": { maxOutputTokens: 3_000, maxInputTokens: 12_000 },
};

/** For a role missing from the table: a new role is capped like a mid-sized one until it is given its own row. */
export const DEFAULT_ROLE_LIMITS: RoleLimits = { maxOutputTokens: 2_000, maxInputTokens: 12_000 };

export function roleLimits(role: string): RoleLimits {
  return Object.hasOwn(ROLE_LIMITS, role) ? (ROLE_LIMITS[role] ?? DEFAULT_ROLE_LIMITS) : DEFAULT_ROLE_LIMITS;
}
