import { AsyncLocalStorage } from "node:async_hooks";
import { TIER_CREDIT_WEIGHT, creditsFor, type RunRecord, type Tier } from "@tutorio/ai";
import { recordCreditEvent, type Db } from "@tutorio/db";

/**
 * The running job's credit meter (A-008). Kept apart from the estimate table so `env.ts` and the telemetry can read it
 * without importing every job kind's module (which import `env.ts` back).
 */

/** A `reasoning` call steps down to `standard` once less than this share of the job's hold is left. */
export const STEP_DOWN_FRACTION = 0.25;
/** The least a call is assumed to use, to tell whether another one is affordable: the credits for this many tokens on its tier. */
export const MIN_CALL_TOKENS = 1_000;

/** The job's hold as the running attempt sees it. */
export interface JobCreditStart {
  db: Db;
  userId: string;
  holdId: number;
  /** Credits held. */
  hold: number;
  /** Credits already charged by earlier attempts. */
  charged: number;
}

/** What the model-calling code asks about the job it runs inside. */
export interface JobCreditMeter {
  /** The tier this call may use: `reasoning` becomes `standard` when low; null when the job cannot afford another call. Never moves `verifier`. */
  plan(tier: Tier): Tier | null;
  /** Most tokens a reply on `tier` may use without spending more than what is left. */
  tokenCap(tier: Tier): number;
  /** Charges the calls just made; called by the telemetry funnel every real call goes through. */
  charge(records: readonly RunRecord[]): Promise<void>;
}

function createMeter(start: JobCreditStart, now: () => Date): JobCreditMeter {
  let used = start.charged;
  const remaining = (): number => Math.max(0, start.hold - used);
  return {
    plan(tier) {
      // Checking is never downgraded: a verifier call that cannot be afforded stops the work instead.
      const planned: Tier = tier === "reasoning" && remaining() < start.hold * STEP_DOWN_FRACTION ? "standard" : tier;
      return remaining() >= creditsFor(planned, MIN_CALL_TOKENS) ? planned : null;
    },
    tokenCap: (tier) => Math.floor((remaining() * 1_000) / TIER_CREDIT_WEIGHT[tier]),
    async charge(records) {
      // Each provider attempt is a call, so each is rounded up on its own.
      const credits = records.reduce((sum, r) => sum + creditsFor(r.tier, r.tokensIn + r.tokensOut), 0);
      if (credits === 0) return;
      used += credits;
      await recordCreditEvent(start.db, start.userId, { kind: "charge", credits, holdId: start.holdId }, now());
    },
  };
}

const current = new AsyncLocalStorage<JobCreditMeter>();

/**
 * Runs `fn` as a job that holds credits. Every model call made inside it (however deep, whichever gateway path) reaches
 * the meter through the shared telemetry, so no handler has to pass anything along.
 */
export function withJobCredits<T>(start: JobCreditStart & { now: () => Date }, fn: () => Promise<T>): Promise<T> {
  return current.run(createMeter(start, start.now), fn);
}

/** The meter of the job this code runs inside; undefined outside a metered job (sessions, Dev Mode, shared work). */
export const currentJobCredits = (): JobCreditMeter | undefined => current.getStore();

