/**
 * Student credits (D-39): a ledger of timestamped entries read through rolling windows, never a counter that resets.
 * Pure: events and `now` in, numbers out. Unit: 1 credit = 1,000 tokens on the `fast` tier; heavier tiers multiply it
 * (weights live in `@tutorio/ai` config). Window limits live here because the ledger, not the gateway, owns them.
 */

export type CreditEventKind = "hold" | "charge" | "release";

export interface CreditEvent {
  kind: CreditEventKind;
  /** Whole credits, never negative; the kind says which way they move. */
  credits: number;
  /** The job the entry belongs to; null for an entry no job can settle. */
  jobId: string | null;
  createdAt: Date;
}

export type CreditWindowName = "5h" | "24h" | "7d";

export interface CreditWindowSpec {
  name: CreditWindowName;
  ms: number;
  limit: number;
}

const HOUR_MS = 3_600_000;

export const CREDIT_WINDOWS: readonly CreditWindowSpec[] = [
  { name: "5h", ms: 5 * HOUR_MS, limit: 600 },
  { name: "24h", ms: 24 * HOUR_MS, limit: 1_500 },
  { name: "7d", ms: 7 * 24 * HOUR_MS, limit: 7_500 },
];

export interface CreditWindow {
  name: CreditWindowName;
  used: number;
  limit: number;
  /** `limit - used`, never below 0. */
  remaining: number;
  /** When the oldest counted entry leaves the window and credits come back; null when nothing is counted. */
  nextFreeAt: Date | null;
}

interface Spend {
  credits: number;
  at: number;
}

/**
 * What is spent right now, as dated amounts. A charge is spent at its own time. A hold stays spent until the job's
 * charges and releases cover it: per job, `pending = holds - charges - releases` (never below 0), dated at the job's
 * latest hold, so a hold that is never settled still ages out like any entry. A charge above its hold counts in full.
 * Entries with no job cannot be settled: a charge or hold counts at its own time and a release does nothing.
 * Entries after `now` are ignored.
 */
function spends(events: readonly CreditEvent[], now: number): Spend[] {
  const out: Spend[] = [];
  const jobs = new Map<string, { held: number; settled: number; lastHold: number }>();
  for (const e of events) {
    const at = e.createdAt.getTime();
    if (at > now) continue;
    if (e.jobId === null) {
      if (e.kind !== "release") out.push({ credits: e.credits, at });
      continue;
    }
    const job = jobs.get(e.jobId) ?? { held: 0, settled: 0, lastHold: Number.NEGATIVE_INFINITY };
    jobs.set(e.jobId, job);
    if (e.kind === "hold") {
      job.held += e.credits;
      job.lastHold = Math.max(job.lastHold, at);
    } else {
      job.settled += e.credits;
      if (e.kind === "charge") out.push({ credits: e.credits, at });
    }
  }
  for (const job of jobs.values()) {
    const pending = job.held - job.settled;
    if (pending > 0) out.push({ credits: pending, at: job.lastHold });
  }
  return out;
}

/** Per-window use at `now`. An entry counts while `now - window < createdAt <= now`: one exactly a window old has expired. */
export function creditWindows(events: readonly CreditEvent[], now: Date): CreditWindow[] {
  const t = now.getTime();
  const all = spends(events, t);
  return CREDIT_WINDOWS.map(({ name, ms, limit }) => {
    let used = 0;
    let oldest = Number.POSITIVE_INFINITY;
    for (const s of all) {
      if (s.at <= t - ms || s.credits <= 0) continue;
      used += s.credits;
      oldest = Math.min(oldest, s.at);
    }
    return { name, used, limit, remaining: Math.max(0, limit - used), nextFreeAt: Number.isFinite(oldest) ? new Date(oldest + ms) : null };
  });
}

/** True only when every window has room for `amount` whole credits. */
export function canSpend(events: readonly CreditEvent[], now: Date, amount: number): boolean {
  if (!Number.isInteger(amount) || amount < 0) return false;
  return creditWindows(events, now).every((w) => w.remaining >= amount);
}
