import type { MasteryAttempt } from "./mastery";

/**
 * A continuous estimate of each learner's grip on a concept, computed from the same attempt history as the mastery
 * rules. It never changes a mastery state: `computeMastery` stays the only authority. It feeds what the learner sees
 * (a strength meter that rises with practice and fades without it), question difficulty targeting, and which due
 * review goes first.
 *
 * Two parts:
 * - Knowledge: Bayesian knowledge tracing. The probability the learner knows the idea, updated per answer. Moves
 *   within a session, so practice is visibly rewarded.
 * - Memory: an FSRS-style stability (days until recall drops to 90%). Grows only when a concept is recalled after a
 *   gap, which is why same-day repetition does not inflate it.
 */

const DAY_MS = 86_400_000;

/** BKT parameters. Deliberately conservative starting values; recalibrate once real attempt data exists. */
const P_INIT = 0.15;
/** Learning credited after an answer that was at least partly right. Misses earn none, so repeated misses drive knowledge toward zero. */
const P_LEARN = 0.1;
/** Below this many counted answers, strength is too noisy to show as a number. */
export const MIN_STRENGTH_EVIDENCE = 3;
const P_SLIP = 0.1;
const P_GUESS = 0.2;

export type Grade = 1 | 2 | 3 | 4;

export interface LearnerEstimate {
  /** Probability the learner knows the concept right after their latest answer, 0..1. */
  pKnown: number;
  /** Days until predicted recall falls to 90%. 0 before any counted attempt. */
  stabilityDays: number;
  /** 1 (easy for this learner) to 10 (hard). */
  difficulty: number;
  lastPracticedAt: string | null;
  /** Predicted chance of recall at `now`, 0..1. */
  retrievability: number;
  /** Knowledge discounted by forgetting, 0..100. */
  strength: number;
  /** `strength` once there is enough evidence to show it (MIN_STRENGTH_EVIDENCE answers), otherwise null. */
  shownStrength: number | null;
  /** Counted attempts the estimate is based on. */
  evidence: number;
}

const counts = (a: MasteryAttempt): boolean => a.outcome !== "insufficient_evidence" && a.verification_tier !== "unverified";
const clamp = (x: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, x));

/** How the attempt maps onto a recall grade: again, hard, good, easy. */
export function gradeAttempt(a: MasteryAttempt): Grade {
  if (a.outcome === "incorrect" || a.max_hint_level >= 5) return 1;
  if (a.outcome === "partially_correct" || a.max_hint_level >= 2) return 2;
  if (a.outcome === "correct" && a.max_hint_level === 0 && a.self_reported_confidence === "high") return 4;
  return 3;
}

/**
 * Chance a learner who does not know the idea still answers correctly. Bigger hints and admitted guesses make a
 * correct answer weaker evidence; harder questions make it stronger.
 */
function guessChance(a: MasteryAttempt): number {
  let g = P_GUESS;
  if (a.max_hint_level >= 2) g = 0.5;
  if (a.self_reported_confidence === "low") g = Math.max(g, 0.5);
  const d = a.difficulty ?? 3;
  return clamp(g * ((6 - d) / 3), 0.05, 0.9);
}

/** A confident wrong answer is stronger evidence of a gap than a hesitant one. */
function slipChance(a: MasteryAttempt): number {
  return a.self_reported_confidence === "high" ? P_SLIP / 2 : P_SLIP;
}

function bktUpdate(p: number, a: MasteryAttempt): number {
  const guess = guessChance(a);
  const slip = slipChance(a);
  const ifCorrect = (p * (1 - slip)) / (p * (1 - slip) + (1 - p) * guess);
  const ifIncorrect = (p * slip) / (p * slip + (1 - p) * (1 - guess));
  let posterior: number;
  if (a.max_hint_level >= 5 && a.outcome === "correct") posterior = p; // a copied solution says nothing about knowing it
  else if (a.outcome === "correct") posterior = ifCorrect;
  else if (a.outcome === "partially_correct") posterior = (ifCorrect + ifIncorrect) / 2;
  else posterior = ifIncorrect;
  // Credit learning only where the answer shows some of it; a diagnostic miss or a wrong guess teaches nothing measurable.
  const learn = a.outcome === "incorrect" ? 0 : P_LEARN;
  return clamp(posterior + (1 - posterior) * learn, 0.001, 0.999);
}

const INITIAL_STABILITY: Record<Grade, number> = { 1: 0.4, 2: 1, 3: 2.5, 4: 6 };

export function recall(stabilityDays: number, elapsedDays: number): number {
  if (stabilityDays <= 0) return 0;
  return 1 / (1 + Math.max(0, elapsedDays) / (9 * stabilityDays));
}

function nextStability(s: number, d: number, r: number, g: Grade): number {
  if (g === 1) {
    const lapsed = 1.9 * Math.pow(d, -0.1) * (Math.pow(s + 1, 0.3) - 1) * Math.exp(2 * (1 - r));
    return clamp(Math.min(s, lapsed), 0.1, 36500);
  }
  const hard = g === 2 ? 0.5 : 1;
  const easy = g === 4 ? 1.5 : 1;
  const growth = Math.exp(1.5) * (11 - d) * Math.pow(s, -0.2) * (Math.exp(1 - r) - 1) * hard * easy;
  return clamp(s * (1 + growth), 0.1, 36500);
}

function nextDifficulty(d: number, g: Grade): number {
  const moved = clamp(d - 0.6 * (g - 3), 1, 10);
  return 0.9 * moved + 0.1 * 5; // drift back toward the middle so one bad day is not permanent
}

/** Fold a concept's attempts (any order) into an estimate as of `now`. `prior` seeds knowledge, e.g. from a diagnostic. */
export function estimateLearner(attempts: readonly MasteryAttempt[], now: string, prior = P_INIT): LearnerEstimate {
  const counted = attempts.filter(counts).toSorted((x, y) => Date.parse(x.created_at) - Date.parse(y.created_at));
  let p = clamp(prior, 0.001, 0.999);
  let s = 0;
  let d = 5;
  let last: number | null = null;
  for (const a of counted) {
    const at = Date.parse(a.created_at);
    const g = gradeAttempt(a);
    p = bktUpdate(p, a);
    if (last === null) {
      s = INITIAL_STABILITY[g];
      d = clamp(5 - (g - 3), 1, 10);
    } else {
      s = nextStability(s, d, recall(s, (at - last) / DAY_MS), g);
      d = nextDifficulty(d, g);
    }
    last = at;
  }
  const r = last === null ? 0 : recall(s, (Date.parse(now) - last) / DAY_MS);
  const lastPracticedAt = last === null ? null : new Date(last).toISOString();
  return {
    pKnown: counted.length === 0 ? 0 : p,
    stabilityDays: s,
    difficulty: d,
    lastPracticedAt,
    retrievability: r,
    strength: counted.length === 0 ? 0 : Math.round(p * r * 100),
    shownStrength: counted.length < MIN_STRENGTH_EVIDENCE ? null : Math.round(p * r * 100),
    evidence: counted.length,
  };
}

/**
 * The authored difficulty (1-5) to aim for next: the level where this learner is likely, but not certain, to
 * succeed. Low knowledge starts easy; high knowledge is stretched.
 */
export function targetDifficulty(e: LearnerEstimate): number {
  if (e.evidence === 0) return 1;
  const byKnowledge = e.pKnown < 0.4 ? 1 : e.pKnown < 0.6 ? 2 : e.pKnown < 0.8 ? 3 : e.pKnown < 0.92 ? 4 : 5;
  // One step up per answer at most, so two lucky answers cannot jump a learner to the hardest items.
  return Math.min(byKnowledge, 1 + e.evidence);
}

/** Words for the strength number, so the meter is never just a bar. */
export function strengthLabel(strength: number): string {
  if (strength >= 85) return "Solid";
  if (strength >= 65) return "Strong";
  if (strength >= 40) return "Getting there";
  if (strength > 0) return "Shaky";
  return "Not started";
}

export interface FadeForecast {
  conceptId: string;
  strengthNow: number;
  strengthThen: number;
  /** When the strength first drops to a weaker label, to the hour. */
  crossesAt: string;
}

const FORECAST_STEP_MS = 6 * 3_600_000;

/**
 * Concepts whose strength will drop to a weaker label within `horizonDays` if left alone, soonest first. Only concepts
 * with a shown strength of at least "Getting there" qualify, so the forecast warns about something worth keeping.
 * It reads the same memory model as the strength meter, so the warning is the meter's own prediction, not a nudge.
 */
export function forecastFade(byConcept: ReadonlyMap<string, readonly MasteryAttempt[]>, now: string, horizonDays = 2): FadeForecast[] {
  const start = Date.parse(now);
  const out: FadeForecast[] = [];
  for (const [conceptId, attempts] of byConcept) {
    const current = estimateLearner(attempts, now);
    if (current.shownStrength === null || current.strength < 40) continue;
    const label = strengthLabel(current.strength);
    for (let t = start + FORECAST_STEP_MS; t <= start + horizonDays * DAY_MS; t += FORECAST_STEP_MS) {
      const later = estimateLearner(attempts, new Date(t).toISOString()).strength;
      if (strengthLabel(later) !== label) {
        out.push({ conceptId, strengthNow: current.strength, strengthThen: later, crossesAt: new Date(t).toISOString() });
        break;
      }
    }
  }
  return out.toSorted((a, b) => Date.parse(a.crossesAt) - Date.parse(b.crossesAt));
}

export interface Calibration {
  /** Decisive answers that came with a confidence rating. */
  samples: number;
  /** Mean squared gap between stated confidence and the result; 0 is perfect, 0.25 is coin-flip. Null below 4 samples. */
  brier: number | null;
  certainButWrong: number;
  guessingButRight: number;
  /** One sentence of advice, or null when there is not enough to say. */
  advice: string | null;
}

const CONFIDENCE_PROB = { low: 0.33, medium: 0.66, high: 0.9 } as const;

/** Only recent answers count, so advice reflects how the learner rates themselves now, not months ago. */
export const CALIBRATION_WINDOW = 20;

/** How well the learner's confidence matches their recent results. A metacognitive signal; it never affects a grade or state. */
export function calibrate(attempts: readonly MasteryAttempt[]): Calibration {
  const allRated = attempts.filter(
    (a): a is MasteryAttempt & { self_reported_confidence: "low" | "medium" | "high" } =>
      counts(a) && (a.outcome === "correct" || a.outcome === "incorrect") && a.self_reported_confidence != null,
  );
  const rated = allRated.toSorted((x, y) => Date.parse(x.created_at) - Date.parse(y.created_at)).slice(-CALIBRATION_WINDOW);
  const certain = rated.filter((a) => a.self_reported_confidence === "high");
  const guessing = rated.filter((a) => a.self_reported_confidence === "low");
  const certainButWrong = certain.filter((a) => a.outcome === "incorrect").length;
  const guessingButRight = guessing.filter((a) => a.outcome === "correct").length;
  if (rated.length < 4) return { samples: rated.length, brier: null, certainButWrong, guessingButRight, advice: null };
  const brier =
    rated.reduce((sum, a) => sum + (CONFIDENCE_PROB[a.self_reported_confidence] - (a.outcome === "correct" ? 1 : 0)) ** 2, 0) / rated.length;
  let advice: string | null = null;
  if (certainButWrong >= 2 && certainButWrong / certain.length >= 0.4) {
    advice = "When you feel certain here you are often wrong. Before submitting, check one step out loud.";
  } else if (guessingButRight >= 2 && guessingButRight / guessing.length >= 0.6) {
    advice = "You know more than you think: most of your \"guessing\" answers were right. Trust your reasoning a little more.";
  } else if (brier <= 0.15) {
    advice = "Your confidence matches your results. That self-awareness is a real skill.";
  }
  return { samples: rated.length, brier: Math.round(brier * 1000) / 1000, certainButWrong, guessingButRight, advice };
}
