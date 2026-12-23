import { creditWindows, nextAvailableAt, type CreditEvent } from "@tutorio/core";
import { getJobHold, listCreditEvents, listUnreleasedEndedHolds, recordCreditEvent, withUserCreditLock, type Db, type JobRow } from "@tutorio/db";
import type { JobCreditStart } from "./credit-meter";
import { wasPaused } from "./provider-pause";

/**
 * Credits each kind of student job holds when it starts (D-39, A-008). The values come from the generation benchmark's
 * token counts and are placeholders until they are measured: a job is charged what it really used, so a wrong guess
 * only changes how much room a student needs to start it. Keep each under the smallest window (600) or it never fits.
 * A kind not listed here is not metered. Kinds are written out, not imported: the handlers' modules import the job runner,
 * which reads this table (a test checks each name against its constant).
 */
export const JOB_CREDIT_ESTIMATE: Readonly<Record<string, number>> = {
  "module.build_map": 150,
  "module.generate_concept": 120,
  "module.map_chunks": 60,
  "past_paper.extract": 100,
  "keys.resolve": 100,
  "keys.mark_scheme": 100,
  "keys.regrade": 150,
  "module.link": 40,
  "drop.analyse": 40,
  "drop.notes": 120,
  // A whole new-topic course: a plan, questions for each concept and their checks. The largest job a student starts.
  "course.build": 400,
  // One fast-tier call over an upload's passages (P-005).
  "flashcards.build": 60,
  // Notes, a short quiz and a deck from one upload (P-006): the revision sheet, one quiz call and the flashcards call.
  "study_pack.build": 240,
};

export function creditEstimateFor(kind: string): number | null {
  return JOB_CREDIT_ESTIMATE[kind] ?? null;
}

export type Limited = { ok: false; shortfall: number; nextAvailableAt: Date | null };

/** How far short each window is for `amount`, and the earliest time all three have room. Null when it fits now. */
function limitedBy(events: readonly CreditEvent[], now: Date, amount: number): Limited | null {
  const windows = creditWindows(events, now);
  const shortfall = Math.max(0, ...windows.map((w) => amount - w.remaining));
  if (shortfall === 0) return null;
  // `nextAvailableAt`, not a window's `oldestExpiresAt`: the first window to free up may leave another still short.
  return { ok: false, shortfall, nextAvailableAt: nextAvailableAt(events, now, amount) };
}

/** The data the "Limited" screen shows for a job kind: ok when it would start now. */
export async function limitedFor(db: Db, userId: string, kind: string, now: Date): Promise<{ ok: true } | Limited> {
  const amount = creditEstimateFor(kind);
  if (amount === null) return { ok: true };
  return limitedBy(await listCreditEvents(db, userId, now), now, amount) ?? { ok: true };
}

/**
 * Takes the job's hold, or refuses it before any model call. A retry or continuation finds its hold already there and
 * is not checked again. Shared work (no student) and kinds without an estimate are not metered (meter is null).
 */
export async function startJobCredits(
  db: Db,
  row: Pick<JobRow, "id" | "kind" | "userId" | "lastError">,
  now: Date,
): Promise<{ ok: true; start: JobCreditStart | null } | Limited> {
  const estimate = creditEstimateFor(row.kind);
  if (row.userId === null || estimate === null) return { ok: true, start: null };
  const userId = row.userId;
  // One transaction under the user's credit lock: a second job of this user waits here, then sees the first one's hold.
  return withUserCreditLock(db, userId, async (tx): Promise<{ ok: true; start: JobCreditStart | null } | Limited> => {
    const existing = await getJobHold(tx, userId, row.id);
    // A released hold means the job already ended, unless it was released when the job paused for a provider (A-009):
    // that job takes a new hold below. Whatever still runs under an ended job's hold is not metered.
    if (existing !== null && !(existing.released && wasPaused(row.lastError))) return { ok: true, start: existing.released ? null : { db, userId, holdId: existing.holdId, hold: existing.credits, charged: existing.charged } };
    const limited = limitedBy(await listCreditEvents(tx, userId, now), now, estimate);
    if (limited !== null) return limited;
    const holdId = await recordCreditEvent(tx, userId, { kind: "hold", credits: estimate, jobId: row.id }, now);
    if (holdId === null) throw new Error("startJobCredits: the hold was refused for a job this user owns");
    return { ok: true, start: { db, userId, holdId, hold: estimate, charged: 0 } };
  });
}

/** Releases what the job did not use. Safe to call twice: a released hold is left alone. */
export async function finishJobCredits(db: Db, userId: string, jobId: string, now: Date): Promise<void> {
  const hold = await getJobHold(db, userId, jobId);
  if (hold === null || hold.released) return;
  await recordCreditEvent(db, userId, { kind: "release", credits: Math.max(0, hold.credits - hold.charged), holdId: hold.holdId }, now);
}

/** Settles jobs that ended without passing through the runner's own finish (cancelled, or timed out). Returns how many. */
export async function releaseEndedHolds(db: Db, now: Date, limit = 50): Promise<number> {
  const ended = await listUnreleasedEndedHolds(db, limit);
  for (const { userId, jobId } of ended) await finishJobCredits(db, userId, jobId, now);
  return ended.length;
}

export { STEP_DOWN_FRACTION, MIN_CALL_TOKENS, currentJobCredits, withJobCredits, type JobCreditMeter, type JobCreditStart } from "./credit-meter";
