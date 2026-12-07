/**
 * Student credits (D-39): a ledger of timestamped entries read through rolling windows, never a counter that resets.
 * Pure: events and `now` in, numbers out. Unit: 1 credit = 1,000 tokens on the `fast` tier; heavier tiers multiply it
 * (weights live in `@tutorio/ai` config). Window limits live here because the ledger, not the gateway, owns them.
 */

export type CreditEventKind = "hold" | "charge" | "release";

export interface CreditEvent {
  /** The row id. A charge or release names its hold by this. */
  id: number;
  kind: CreditEventKind;
  /** Whole credits, never negative; the kind says which way they move. */
  credits: number;
  /** For information only (it is cleared when a job is purged); window math never reads it. */
  jobId: string | null;
  /** The hold a charge or release settles; null on a hold. A charge or release with no matching hold stands alone. */
  holdId: number | null;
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
  /** When the oldest counted entry leaves the window; null when nothing is counted. Not a retry time: use `nextAvailableAt`. */
  oldestExpiresAt: Date | null;
}

interface Spend {
  credits: number;
  at: number;
}

/**
 * What is spent right now, as dated amounts. A charge is spent at its own time. A hold stays spent until the charges and
 * releases that name it (by `holdId`, never by job) cover it: `pending = credits - charges - releases` (never below 0),
 * dated at that hold's own time, so an unsettled hold ages out like any entry and one hold never re-dates another.
 * A charge above its hold counts in full. A charge whose hold is not in `events` counts at its own time; a release
 * whose hold is not in `events` does nothing. Entries after `now` are ignored.
 */
function spends(events: readonly CreditEvent[], now: number): Spend[] {
  const out: Spend[] = [];
  const holds = new Map<number, { credits: number; at: number; settled: number }>();
  for (const e of events) {
    if (e.kind === "hold" && e.createdAt.getTime() <= now) holds.set(e.id, { credits: e.credits, at: e.createdAt.getTime(), settled: 0 });
  }
  for (const e of events) {
    const at = e.createdAt.getTime();
    if (at > now || e.kind === "hold") continue;
    const hold = e.holdId === null ? undefined : holds.get(e.holdId);
    if (hold !== undefined) hold.settled += e.credits;
    if (e.kind === "charge") out.push({ credits: e.credits, at });
  }
  for (const hold of holds.values()) {
    const pending = hold.credits - hold.settled;
    if (pending > 0) out.push({ credits: pending, at: hold.at });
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
    return { name, used, limit, remaining: Math.max(0, limit - used), oldestExpiresAt: Number.isFinite(oldest) ? new Date(oldest + ms) : null };
  });
}

/** True only when every window has room for `amount` whole credits. */
export function canSpend(events: readonly CreditEvent[], now: Date, amount: number): boolean {
  if (!Number.isInteger(amount) || amount < 0) return false;
  return creditWindows(events, now).every((w) => w.remaining >= amount);
}

/**
 * The earliest time at which all three windows have room for `amount`, given that entries expire. `now` when it fits
 * now; null when `amount` is not a whole number of 0 or more, or is more than a window's limit (it can never fit).
 * Expiry only ever frees room, so the answer is `now` or one of the moments an entry leaves a window.
 */
export function nextAvailableAt(events: readonly CreditEvent[], now: Date, amount: number): Date | null {
  if (!Number.isInteger(amount) || amount < 0) return null;
  if (CREDIT_WINDOWS.some((w) => amount > w.limit)) return null;
  const t = now.getTime();
  const times = new Set<number>([t]);
  for (const s of spends(events, t)) {
    for (const { ms } of CREDIT_WINDOWS) if (s.at + ms > t) times.add(s.at + ms);
  }
  for (const at of [...times].sort((a, b) => a - b)) {
    if (canSpend(events, new Date(at), amount)) return new Date(at);
  }
  return null;
}
