import { AsyncLocalStorage } from "node:async_hooks";

/**
 * Pausing a job when every provider is out of quota or money (A-009, D-39). Kept free of imports from `env.ts` and the
 * runner, like `credit-meter.ts`, so both can use it without a cycle.
 */

/** The first wait, doubling on each pause in a row up to the cap. */
export const PAUSE_BASE_MS = 5 * 60_000;
export const PAUSE_MAX_MS = 60 * 60_000;

/** After this many pauses in a row (about a day at the 1-hour cap) the job fails with `provider_exhausted` instead of waiting again. */
export const MAX_PAUSES = 24;

/** How long the `n`-th pause in a row (1-based) waits: 5 minutes, doubling, never more than an hour. */
export function pausedFor(n: number): number {
  const doublings = Math.min(Math.max(n, 1) - 1, 10); // 2^10 is already far past the cap; this keeps the shift small
  return Math.min(PAUSE_BASE_MS * 2 ** doublings, PAUSE_MAX_MS);
}

const PREFIX = "provider_exhausted";
/** The job's `last_error` while it waits: a code with the pause count, so the next pause knows how long to wait. No content. */
export const pauseCode = (n: number): string => `${PREFIX}.${String(n)}`;

/** How many pauses in a row ended in this `last_error` (0 when the job last failed for another reason, or never failed). */
export function pausesIn(lastError: string | null): number {
  const m = new RegExp(`^${PREFIX}\\.(\\d{1,6})$`).exec(lastError ?? "");
  return m?.[1] === undefined ? 0 : Number(m[1]);
}

/** True for a job that is waiting for a provider to recover (or was, when it last ran). */
export const wasPaused = (lastError: string | null): boolean => pausesIn(lastError) > 0;

const current = new AsyncLocalStorage<{ exhausted: boolean }>();

/**
 * Runs a job's handler and reports whether any model call inside it found every provider of its tier out of quota or
 * money. The gateway's answer is turned into this flag in the telemetry funnel every real call goes through, so no handler
 * has to pass anything along (the same shape as the credit meter).
 */
export async function watchProviders<T>(fn: () => Promise<T>): Promise<{ value: T; exhausted: boolean }> {
  const watch = { exhausted: false };
  const value = await current.run(watch, fn);
  return { value, exhausted: watch.exhausted };
}

/** Called when the gateway answers `exhausted`. Outside a watched job (a student's session) it does nothing. */
export function noteProviderExhausted(): void {
  const watch = current.getStore();
  if (watch !== undefined) watch.exhausted = true;
}
