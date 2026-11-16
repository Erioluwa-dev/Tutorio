import { describe, expect, test } from "bun:test";
import { calibrate, estimateLearner, forecastFade, gradeAttempt, recall, strengthLabel, targetDifficulty } from "./learner-model";
import type { AttemptOutcome, MasteryAttempt } from "./mastery";

const T0 = Date.parse("2026-03-01T09:00:00Z");
const DAY = 86_400_000;
let n = 0;
function on(day: number, outcome: AttemptOutcome, opts: Partial<MasteryAttempt> = {}): MasteryAttempt {
  n += 1;
  return {
    id: `a${String(n)}`,
    outcome,
    max_hint_level: 0,
    variant_group: `g${String(n)}`,
    is_transfer: false,
    created_at: new Date(T0 + day * DAY).toISOString(),
    ...opts,
  };
}
const at = (day: number): string => new Date(T0 + day * DAY).toISOString();

describe("gradeAttempt", () => {
  test("maps outcome, hints and confidence onto again / hard / good / easy", () => {
    expect(gradeAttempt(on(0, "incorrect"))).toBe(1);
    expect(gradeAttempt(on(0, "correct", { max_hint_level: 5 }))).toBe(1);
    expect(gradeAttempt(on(0, "correct", { max_hint_level: 3 }))).toBe(2);
    expect(gradeAttempt(on(0, "partially_correct"))).toBe(2);
    expect(gradeAttempt(on(0, "correct", { max_hint_level: 1 }))).toBe(3);
    expect(gradeAttempt(on(0, "correct", { self_reported_confidence: "high" }))).toBe(4);
  });
});

describe("estimateLearner", () => {
  test("no counted attempts means nothing is known and the strength is zero", () => {
    const e = estimateLearner([on(0, "insufficient_evidence")], at(0));
    expect(e.evidence).toBe(0);
    expect(e.strength).toBe(0);
    expect(e.lastPracticedAt).toBeNull();
  });

  test("solo correct answers raise knowledge within a session; misses lower it", () => {
    const one = estimateLearner([on(0, "correct")], at(0));
    const two = estimateLearner([on(0, "correct"), on(0.01, "correct")], at(0.01));
    const missed = estimateLearner([on(0, "correct"), on(0.01, "incorrect")], at(0.01));
    expect(two.pKnown).toBeGreaterThan(one.pKnown);
    expect(missed.pKnown).toBeLessThan(two.pKnown);
  });

  test("a correct answer after the full solution is not evidence of knowing", () => {
    const base = estimateLearner([on(0, "incorrect")], at(0));
    const copied = estimateLearner([on(0, "incorrect"), on(0.01, "correct", { max_hint_level: 5 })], at(0.01));
    const solo = estimateLearner([on(0, "incorrect"), on(0.01, "correct")], at(0.01));
    // Only the learning transition moves it; the copied answer adds no evidence.
    expect(copied.pKnown).toBeLessThan(solo.pKnown);
    expect(copied.pKnown).toBeGreaterThan(base.pKnown);
  });

  test("a correct answer with a big hint or an admitted guess is weaker evidence", () => {
    const solo = estimateLearner([on(0, "correct")], at(0)).pKnown;
    expect(estimateLearner([on(0, "correct", { max_hint_level: 3 })], at(0)).pKnown).toBeLessThan(solo);
    expect(estimateLearner([on(0, "correct", { self_reported_confidence: "low" })], at(0)).pKnown).toBeLessThan(solo);
  });

  test("strength fades with time away and memory only grows when recalled after a gap", () => {
    const attempts = [on(0, "correct"), on(0.01, "correct")];
    const fresh = estimateLearner(attempts, at(0.01));
    const later = estimateLearner(attempts, at(20));
    expect(later.strength).toBeLessThan(fresh.strength);
    const sameDay = estimateLearner([on(0, "correct"), on(0.001, "correct"), on(0.002, "correct")], at(0.002));
    const spaced = estimateLearner([on(0, "correct"), on(3, "correct"), on(10, "correct")], at(10));
    expect(spaced.stabilityDays).toBeGreaterThan(sameDay.stabilityDays * 2);
  });

  test("a lapse after a gap shrinks memory stability", () => {
    const before = estimateLearner([on(0, "correct"), on(5, "correct")], at(5));
    const after = estimateLearner([on(0, "correct"), on(5, "correct"), on(15, "incorrect")], at(15));
    expect(after.stabilityDays).toBeLessThan(before.stabilityDays);
  });

  test("repeated misses drive knowledge toward zero instead of a floor", () => {
    const misses = Array.from({ length: 8 }, (_, i) => on(i * 0.01, "incorrect"));
    expect(estimateLearner(misses, at(0.1)).pKnown).toBeLessThan(0.02);
  });

  test("strength is only shown once there are three counted answers", () => {
    expect(estimateLearner([on(0, "correct", { self_reported_confidence: "high" })], at(0)).shownStrength).toBeNull();
    const three = estimateLearner([on(0, "correct"), on(0.01, "correct"), on(0.02, "correct")], at(0.02));
    expect(three.shownStrength).toBe(three.strength);
  });

  test("unverified questions never count", () => {
    expect(estimateLearner([on(0, "correct", { verification_tier: "unverified" })], at(0)).evidence).toBe(0);
  });
});

describe("helpers", () => {
  test("recall is 90% after one stability period", () => {
    expect(recall(5, 5)).toBeCloseTo(0.9, 5);
    expect(recall(0, 1)).toBe(0);
  });

  test("target difficulty starts easy and stretches as knowledge grows", () => {
    expect(targetDifficulty(estimateLearner([], at(0)))).toBe(1);
    const twoRight = estimateLearner([on(0, "correct"), on(0.01, "correct")], at(0.01));
    expect(targetDifficulty(twoRight)).toBeLessThanOrEqual(3);
    const strong = estimateLearner([on(0, "correct"), on(0.01, "correct"), on(0.02, "correct"), on(0.03, "correct")], at(0.03));
    expect(targetDifficulty(strong)).toBeGreaterThanOrEqual(4);
  });

  test("strength always has words", () => {
    expect(strengthLabel(0)).toBe("Not started");
    expect(strengthLabel(30)).toBe("Shaky");
    expect(strengthLabel(90)).toBe("Solid");
  });
});

describe("forecastFade", () => {
  test("warns about a concept about to drop a label, soonest first, and ignores ones too new or too weak to matter", () => {
    const crammed = [on(0, "correct"), on(0.001, "correct"), on(0.002, "correct"), on(0.003, "correct")];
    const spaced = [on(0, "correct"), on(4, "correct"), on(12, "correct"), on(30, "correct")];
    const tooNew = [on(0, "correct")];
    const weak = Array.from({ length: 4 }, (_, i) => on(i * 0.001, "incorrect"));
    const byConcept = new Map([["crammed", crammed], ["spaced", spaced], ["new", tooNew], ["weak", weak]]);
    const soon = forecastFade(byConcept, at(30.01), 2);
    expect(soon.map((f) => f.conceptId)).not.toContain("new");
    expect(soon.map((f) => f.conceptId)).not.toContain("weak");
    for (const f of soon) {
      expect(strengthLabel(f.strengthThen)).not.toBe(strengthLabel(f.strengthNow));
      expect(Date.parse(f.crossesAt)).toBeGreaterThan(Date.parse(at(30.01)));
    }
    const sorted = soon.map((f) => Date.parse(f.crossesAt));
    expect(sorted).toEqual(sorted.toSorted((a, b) => a - b));
  });

  test("a freshly crammed concept fades within days; a well-spaced one holds", () => {
    const crammed = [on(0, "correct"), on(0.001, "correct"), on(0.002, "correct"), on(0.003, "correct")];
    const spaced = [on(0, "correct"), on(4, "correct"), on(12, "correct"), on(30, "correct")];
    const crammedSoon = forecastFade(new Map([["c", crammed]]), at(0.01), 7);
    expect(crammedSoon).toHaveLength(1);
    expect(forecastFade(new Map([["s", spaced]]), at(30.01), 2)).toHaveLength(0);
  });
});

describe("calibrate", () => {
  test("says nothing until there are four rated, decisive answers", () => {
    const c = calibrate([on(0, "correct", { self_reported_confidence: "high" })]);
    expect(c.brier).toBeNull();
    expect(c.advice).toBeNull();
  });

  test("flags confident mistakes", () => {
    const c = calibrate([
      on(0, "incorrect", { self_reported_confidence: "high" }),
      on(0, "incorrect", { self_reported_confidence: "high" }),
      on(0, "correct", { self_reported_confidence: "high" }),
      on(0, "correct", { self_reported_confidence: "medium" }),
    ]);
    expect(c.certainButWrong).toBe(2);
    expect(c.advice).toContain("certain");
  });

  test("encourages underconfident learners", () => {
    const c = calibrate([
      on(0, "correct", { self_reported_confidence: "low" }),
      on(0, "correct", { self_reported_confidence: "low" }),
      on(0, "correct", { self_reported_confidence: "low" }),
      on(0, "incorrect", { self_reported_confidence: "medium" }),
    ]);
    expect(c.advice).toContain("know more than you think");
  });

  test("only the most recent 20 rated answers count", () => {
    const old = Array.from({ length: 5 }, (_, i) => on(i * 0.01, "incorrect", { self_reported_confidence: "high" }));
    const recent = Array.from({ length: 20 }, (_, i) => on(10 + i * 0.01, "correct", { self_reported_confidence: "high" }));
    const c = calibrate([...old, ...recent]);
    expect(c.samples).toBe(20);
    expect(c.certainButWrong).toBe(0);
  });

  test("praises a good match and ignores partial or unrated answers", () => {
    const c = calibrate([
      on(0, "correct", { self_reported_confidence: "high" }),
      on(0, "correct", { self_reported_confidence: "high" }),
      on(0, "correct", { self_reported_confidence: "high" }),
      on(0, "correct", { self_reported_confidence: "high" }),
      on(0, "partially_correct", { self_reported_confidence: "low" }),
      on(0, "incorrect"),
    ]);
    expect(c.samples).toBe(4);
    expect(c.advice).toContain("matches");
  });
});
