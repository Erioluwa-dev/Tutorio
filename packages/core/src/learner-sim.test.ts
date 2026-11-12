import { describe, expect, test } from "bun:test";
import { estimateLearner, targetDifficulty } from "./learner-model";
import { computeMastery, type AttemptOutcome, type MasteryAttempt, type MasteryState } from "./mastery";
import { computeStreak } from "./progression";

// Synthetic learners replayed through the real learner model and mastery rules (R-012). Each persona is a script of
// answers over days; the assertions are the invariants review round 1 found broken by hand-picked parameters, so a
// recalibration that reintroduces one of them fails here before it reaches a learner.

const DAY = 86_400_000;
const T0 = Date.parse("2026-03-02T09:00:00Z");

interface Step {
  day: number;
  outcome: AttemptOutcome;
  hint?: number;
  transfer?: boolean;
  confidence?: "low" | "medium" | "high";
  difficulty?: number;
}

/** Replays steps in order, applying computeMastery after each one like the service does. */
function replay(steps: readonly Step[]) {
  const attempts: MasteryAttempt[] = [];
  let state: MasteryState = "INTRODUCED";
  const trace: { state: MasteryState; strength: number; target: number; at: string }[] = [];
  for (const [i, s] of steps.entries()) {
    const at = new Date(T0 + s.day * DAY + i * 60_000).toISOString();
    attempts.push({
      id: `a${String(i)}`,
      outcome: s.outcome,
      max_hint_level: s.hint ?? 0,
      variant_group: `g${String(i)}`,
      is_transfer: s.transfer ?? false,
      created_at: at,
      self_reported_confidence: s.confidence ?? "medium",
      difficulty: s.difficulty ?? 2,
    });
    state = computeMastery({ concept_id: "c", current_state: state, taught: true, attempts }).state;
    const e = estimateLearner(attempts, at);
    trace.push({ state, strength: e.strength, target: targetDifficulty(e), at });
  }
  return { attempts, state, trace };
}

const same = (n: number, step: Step): Step[] => Array.from({ length: n }, (_, i) => ({ ...step, day: step.day + i * 0.001 }));

describe("synthetic learners", () => {
  test("always right, spaced a week apart: proficient, then mastered, strength high, difficulty climbs one step at a time", () => {
    const { state, trace } = replay([
      { day: 0, outcome: "correct" },
      { day: 0.01, outcome: "correct", transfer: true },
      { day: 7.5, outcome: "correct" },
    ]);
    expect(state).toBe("MASTERED");
    expect(trace.at(-1)?.strength).toBeGreaterThan(60);
    for (let i = 1; i < trace.length; i++) expect((trace[i]?.target ?? 0) - (trace[i - 1]?.target ?? 0)).toBeLessThanOrEqual(1);
  });

  test("always wrong: never above introduced, strength sinks toward zero, questions stay easy", () => {
    const { state, trace } = replay(same(10, { day: 0, outcome: "incorrect" }));
    expect(state).toBe("INTRODUCED");
    expect(trace.at(-1)?.strength).toBeLessThan(5);
    expect(trace.every((t) => t.target <= 2)).toBe(true);
  });

  test("guesser who admits guessing: right answers move knowledge less than confident ones", () => {
    const guessed = replay(same(4, { day: 0, outcome: "correct", confidence: "low" })).trace.at(-1)?.strength ?? 0;
    const sure = replay(same(4, { day: 0, outcome: "correct", confidence: "high" })).trace.at(-1)?.strength ?? 0;
    expect(guessed).toBeLessThan(sure);
  });

  test("hint leaner: correct only with big hints never reaches proficient and is weaker than solving alone", () => {
    const leaner = replay(same(6, { day: 0, outcome: "correct", hint: 3, transfer: true }));
    const solo = replay(same(6, { day: 0, outcome: "correct", transfer: true }));
    expect(leaner.state).not.toBe("PROFICIENT");
    expect(leaner.trace.at(-1)?.strength ?? 0).toBeLessThan(solo.trace.at(-1)?.strength ?? 0);
  });

  test("solution copier: correct after the full solution earns nothing", () => {
    const { state } = replay(same(5, { day: 0, outcome: "correct", hint: 5, transfer: true }));
    expect(state).toBe("INTRODUCED");
  });

  test("lapser: a miss at the review and a pass the next day is not mastery; a pass a week later is", () => {
    const base: Step[] = [
      { day: 0, outcome: "correct" },
      { day: 0.01, outcome: "correct", transfer: true },
      { day: 7.5, outcome: "incorrect" },
      { day: 8.5, outcome: "correct" },
    ];
    expect(replay(base).state).toBe("PROFICIENT");
    expect(replay([...base, { day: 15.6, outcome: "correct" }]).state).toBe("MASTERED");
  });

  test("crammer: ten right answers in one sitting build knowledge but not memory, so strength fades by next month", () => {
    const { attempts, trace } = replay(same(10, { day: 0, outcome: "correct" }));
    const now = trace.at(-1)?.strength ?? 0;
    const later = estimateLearner(attempts, new Date(T0 + 30 * DAY).toISOString()).strength;
    expect(now).toBeGreaterThan(80);
    expect(later).toBeLessThan(now * 0.75);
  });

  test("daily learner keeps a streak only on days with a solo correct answer", () => {
    const { attempts } = replay([
      { day: 0, outcome: "correct" },
      { day: 1, outcome: "correct" },
      { day: 2, outcome: "correct", hint: 3 },
      { day: 3, outcome: "correct" },
    ]);
    const streak = computeStreak(attempts, new Date(T0 + 3 * DAY).toISOString());
    expect(streak.current).toBe(1);
    expect(streak.longest).toBe(2);
  });
});
