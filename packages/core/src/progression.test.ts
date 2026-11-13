import { describe, expect, test } from "bun:test";
import type { AttemptOutcome, MasteryAttempt } from "./mastery";
import { computeDailyGoal, computeMilestones, computeStreak, dayNumber } from "./progression";

const T0 = Date.parse("2026-03-01T12:00:00Z");
const DAY = 86_400_000;
let n = 0;
function on(day: number, outcome: AttemptOutcome = "correct", opts: Partial<MasteryAttempt> = {}): MasteryAttempt {
  n += 1;
  return { id: `a${String(n)}`, outcome, max_hint_level: 0, variant_group: "g", is_transfer: false, created_at: new Date(T0 + day * DAY).toISOString(), ...opts };
}
const at = (day: number): string => new Date(T0 + day * DAY).toISOString();

describe("computeStreak", () => {
  test("counts consecutive days with a solo correct answer", () => {
    const s = computeStreak([on(0), on(1), on(2), on(2.1)], at(2));
    expect(s).toEqual({ current: 3, longest: 3, activeToday: true, atRisk: false });
  });

  test("is at risk, not lost, until a full day is skipped", () => {
    expect(computeStreak([on(0), on(1)], at(2))).toEqual({ current: 2, longest: 2, activeToday: false, atRisk: true });
    expect(computeStreak([on(0), on(1)], at(3)).current).toBe(0);
  });

  test("logging in, wrong answers and big-hint answers do not keep a streak", () => {
    const s = computeStreak([on(0), on(1, "incorrect"), on(1, "correct", { max_hint_level: 3 })], at(1));
    expect(s.current).toBe(1);
    expect(s.activeToday).toBe(false);
  });

  test("days follow the learner's time zone", () => {
    // 23:30 UTC on day 0 is already day 1 at UTC+1.
    const late = new Date(Date.parse("2026-03-01T23:30:00Z")).toISOString();
    expect(dayNumber(late, 60)).toBe(dayNumber(late, 0) + 1);
  });

  test("keeps the longest run after a break", () => {
    const s = computeStreak([on(0), on(1), on(2), on(3), on(10)], at(10));
    expect(s.current).toBe(1);
    expect(s.longest).toBe(4);
  });
});

describe("computeDailyGoal", () => {
  test("counts today's solo answers against a target raised by due reviews", () => {
    const g = computeDailyGoal([on(-1), on(0), on(0.1, "incorrect"), on(0.2)], at(0.3), 1);
    expect(g).toEqual({ target: 4, done: 2, met: false });
    expect(computeDailyGoal([on(0), on(0), on(0)], at(0), 0).met).toBe(true);
    expect(computeDailyGoal([], at(0), 10).target).toBe(5);
  });
});

describe("computeMilestones", () => {
  test("earned only from evidence, with progress shown for locked ones", () => {
    const attempts = [on(0), on(0.1, "correct", { is_transfer: true })];
    const streak = computeStreak(attempts, at(0.1));
    const ms = computeMilestones({ attempts, streak, courses: [{ courseId: "c", title: "Recursion", states: ["PROFICIENT", "DEVELOPING"] }] });
    const byId = Object.fromEntries(ms.map((m) => [m.id, m]));
    expect(byId["first-solo"]?.earned).toBe(true);
    expect(byId["new-situation"]?.earned).toBe(true);
    expect(byId["first-proficient"]?.earned).toBe(true);
    expect(byId["first-mastered"]?.earned).toBe(false);
    expect(byId["streak-3"]?.progress).toBe("1 of 3 days");
    expect(byId["course-complete"]?.earned).toBe(false);
  });

  test("a course is complete only when every concept is proficient or better", () => {
    const ms = computeMilestones({ attempts: [], streak: computeStreak([], at(0)), courses: [{ courseId: "c", title: "R", states: ["PROFICIENT", "MASTERED"] }] });
    expect(ms.find((m) => m.id === "course-complete")?.earned).toBe(true);
  });
});
