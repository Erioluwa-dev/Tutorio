export const MASTERY_STATES = ["UNKNOWN", "INTRODUCED", "DEVELOPING", "PROFICIENT", "MASTERED", "REGRESSED"] as const;
export type MasteryState = (typeof MASTERY_STATES)[number];

/**
 * Days to wait before each review of a PROFICIENT concept: the first review (which earns MASTERED) is 7 days after
 * PROFICIENT, then the gap widens after every passed review. The first value is the data model's rule; the rest are a starting guess.
 */
export const REVIEW_INTERVAL_DAYS = [7, 21, 60] as const;
const DAY_MS = 86_400_000;

export type AttemptOutcome = "correct" | "partially_correct" | "incorrect" | "insufficient_evidence";

export interface MasteryAttempt {
  id: string;
  outcome: AttemptOutcome;
  max_hint_level: number;
  variant_group: string;
  is_transfer: boolean;
  created_at: string;
  verification_tier?: "computed" | "grounded" | "model_agreed" | "unverified";
  /** What the learner said before seeing the result. Never changes a state; the learner model and calibration read it. */
  self_reported_confidence?: "low" | "medium" | "high" | null;
  /** The question's authored difficulty, 1 (easiest) to 5. */
  difficulty?: number;
  /**
   * False when the attempt must never count (E-006): its question's key does not count for mastery
   * (`keyCountsForMastery`), or the attempt was voided. Absent means it counts, as before D-10.
   */
  key_counts?: boolean;
  /** Source path matters for assignment Help: its stored answer is not applied to mastery live. */
  mode?: "session" | "past_paper" | "mock" | "assignment_guided" | "assignment_help";
}

/**
 * The one test of whether an attempt is evidence for mastery: a decisive or partial outcome, a question whose tier is
 * not `unverified`, and a key that counts. Every caller that counts evidence uses this.
 */
export function countsAsEvidence(a: MasteryAttempt): boolean {
  return a.outcome !== "insufficient_evidence" && a.verification_tier !== "unverified" && a.key_counts !== false;
}

const isCounted = countsAsEvidence;

export interface MasteryInput {
  concept_id: string;
  current_state: MasteryState;
  taught: boolean;
  attempts: readonly MasteryAttempt[];
  /**
   * Set while a diagnostic is evaluated: answers there only steer the plan, so the result never rises above DEVELOPING.
   * No PROFICIENT, no MASTERED and no recovery from REGRESSED; a fall (regression) still applies.
   */
  cap_at_developing?: boolean;
}

export interface MasteryEvent {
  from_state: MasteryState;
  to_state: MasteryState;
  rule: string;
  evidence_attempt_ids: string[];
}

export interface MasteryResult {
  state: MasteryState;
  event: MasteryEvent | null;
}

const RANK: Record<MasteryState, number> = {
  UNKNOWN: 0,
  INTRODUCED: 1,
  DEVELOPING: 2,
  PROFICIENT: 3,
  MASTERED: 4,
  REGRESSED: -1,
};

const isIndependent = (a: MasteryAttempt): boolean => a.max_hint_level <= 1;

interface Evaluation {
  state: "UNKNOWN" | "INTRODUCED" | "DEVELOPING" | "PROFICIENT";
  rule: string;
  evidence: string[];
}

/** Attempts that may count as evidence after applying the level-5 lockout. */
function evidenceWindow(counted: readonly MasteryAttempt[]): readonly MasteryAttempt[] {
  const lock = counted.findLastIndex((a) => a.max_hint_level >= 5);
  if (lock < 0) return counted;
  // Earlier independent work stays valid evidence; the full solution only pauses increases until a fresh independent solve.
  const unlocked = counted.slice(lock + 1).some((a) => a.outcome === "correct" && isIndependent(a));
  return unlocked ? counted : [];
}

function evaluate(counted: readonly MasteryAttempt[], taught: boolean, all: readonly MasteryAttempt[], capped = false): Evaluation {
  const window = evidenceWindow(counted);
  const correct = window.filter((a) => a.outcome === "correct" && a.max_hint_level <= 4);
  const independent = correct.filter(isIndependent);
  const latestDecisive = all.findLast((a) => a.outcome === "correct" || a.outcome === "incorrect");

  if (!capped && latestDecisive?.outcome !== "incorrect") {
    for (const t of independent.filter((a) => a.is_transfer)) {
      const other = independent.find((a) => a.variant_group !== t.variant_group);
      if (other) {
        return { state: "PROFICIENT", rule: "proficient.two_independent_with_transfer", evidence: [other.id, t.id] };
      }
    }
  }
  const first = correct[0];
  if (first) return { state: "DEVELOPING", rule: "developing.first_correct", evidence: [first.id] };
  const firstAttempt = counted[0];
  if (taught || firstAttempt) {
    return {
      state: "INTRODUCED",
      rule: "introduced.taught_or_attempted",
      evidence: firstAttempt ? [firstAttempt.id] : [],
    };
  }
  return { state: "UNKNOWN", rule: "unknown.no_evidence", evidence: [] };
}

/** Index in `counted` where the most recent regression (two consecutive decisive incorrects) completed, or -1. */
function regressionPoint(counted: readonly MasteryAttempt[]): number {
  let prevIncorrect = false;
  const points: number[] = [];
  counted.forEach((a, i) => {
    if (a.outcome === "partially_correct") return;
    const incorrect = a.outcome === "incorrect";
    if (incorrect && prevIncorrect) points.push(i);
    prevIncorrect = incorrect;
  });
  return points.at(-1) ?? -1;
}

export interface ReviewSchedule {
  /** Independent correct attempts made at or after their due time, oldest first. */
  passedReviewIds: string[];
  nextDueAt: string;
}

/** After a missed review the concept comes back this soon, so the slip is repaired while it is fresh. */
export const RELEARN_DAYS = 1;

/**
 * Review chain for a concept: due 7 days after the attempt that made it PROFICIENT, then each independent correct
 * attempt made once due pushes the next review further out. A decisive miss once due is a lapse: the concept comes
 * back after RELEARN_DAYS. The pass that repairs it is a relearning pass, not a review pass: it restarts the gap
 * ladder at the first rung, and only a later pass counts as remembering. Earlier passes are dropped, so MASTERED can
 * never be earned by a pass made the day after a slip. Null when the attempts never reached PROFICIENT.
 */
export function reviewSchedule(attempts: readonly MasteryAttempt[]): ReviewSchedule | null {
  const counted = attempts.filter(isCounted);
  const entry = counted.findIndex((_, i) => {
    const prefix = counted.slice(0, i + 1);
    return evaluate(prefix, false, prefix).state === "PROFICIENT";
  });
  const entered = counted[entry];
  if (!entered) return null;
  const interval = (passes: number): number => (REVIEW_INTERVAL_DAYS[Math.min(passes, REVIEW_INTERVAL_DAYS.length - 1)] ?? 0) * DAY_MS;
  let due = Date.parse(entered.created_at) + interval(0);
  let step = 0;
  let relearning = false;
  const passedReviewIds: string[] = [];
  for (const a of counted.slice(entry + 1)) {
    const at = Date.parse(a.created_at);
    if (at < due) continue;
    if (a.outcome === "correct" && isIndependent(a)) {
      if (relearning) {
        relearning = false;
        step = 0;
        due = at + interval(0);
      } else {
        passedReviewIds.push(a.id);
        step += 1;
        due = at + interval(step);
      }
    } else if (a.outcome === "incorrect") {
      relearning = true;
      passedReviewIds.length = 0;
      due = at + RELEARN_DAYS * DAY_MS;
    }
  }
  return { passedReviewIds, nextDueAt: new Date(due).toISOString() };
}

/** When the next review of a concept is due, or null while it is not PROFICIENT or MASTERED. */
export function nextReviewAt(state: MasteryState, attempts: readonly MasteryAttempt[]): string | null {
  if (state !== "PROFICIENT" && state !== "MASTERED") return null;
  return reviewSchedule(sinceRegression(attempts))?.nextDueAt ?? null;
}

/** Attempts made after the most recent regression; the earlier history cannot schedule or earn a review. */
function sinceRegression(attempts: readonly MasteryAttempt[]): readonly MasteryAttempt[] {
  const counted = attempts.filter(isCounted);
  return counted.slice(regressionPoint(counted) + 1);
}

export function computeMastery(input: MasteryInput): MasteryResult {
  const from = input.current_state;
  const counted = input.attempts.filter(isCounted);
  const change = (to: MasteryState, rule: string, evidence: string[]): MasteryResult =>
    to === from ? { state: from, event: null } : { state: to, event: { from_state: from, to_state: to, rule, evidence_attempt_ids: evidence } };

  const capped = input.cap_at_developing === true;

  if (from === "REGRESSED") {
    if (capped) return { state: from, event: null };
    const post = counted.slice(regressionPoint(counted) + 1);
    const ev = evaluate(post, false, post);
    return ev.state === "PROFICIENT" ? change("PROFICIENT", "proficient.recovered_after_regression", ev.evidence) : { state: from, event: null };
  }

  if (from === "PROFICIENT" || from === "MASTERED") {
    const lastTwo = counted.filter((a) => a.outcome !== "partially_correct").slice(-2);
    if (lastTwo.length === 2 && lastTwo.every((a) => a.outcome === "incorrect")) {
      return change("REGRESSED", "regressed.two_consecutive_incorrect", lastTwo.map((a) => a.id));
    }
    const passed = from === "PROFICIENT" && !capped ? reviewSchedule(sinceRegression(counted))?.passedReviewIds[0] : undefined;
    const latestDecisive = counted.findLast((a) => a.outcome === "correct" || a.outcome === "incorrect");
    if (passed !== undefined && latestDecisive?.outcome !== "incorrect") {
      return change("MASTERED", "mastered.delayed_independent_correct", [passed]);
    }
    return { state: from, event: null };
  }

  const ev = evaluate(counted, input.taught, counted, capped);
  // State never decreases outside REGRESSED, e.g. when the lockout hides earlier evidence.
  return RANK[ev.state] > RANK[from] ? change(ev.state, ev.rule, ev.evidence) : { state: from, event: null };
}
