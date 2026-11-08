import { describe, expect, test } from "bun:test";
import { daysUntil, evidenceSentence, remainingGaps, summarizeEvidence } from "./evidence";
import type { MasteryAttempt } from "./mastery";

let n = 0;
const at = (p: Partial<MasteryAttempt>): MasteryAttempt => ({
  id: `a${String(++n)}`,
  outcome: "correct",
  max_hint_level: 0,
  variant_group: "g1",
  is_transfer: false,
  created_at: "2026-01-01T00:00:00.000Z",
  ...p,
});

describe("summarizeEvidence", () => {
  test("separates unaided from helped answers, and counts transfer only when unaided", () => {
    const s = summarizeEvidence([
      at({}),
      at({ max_hint_level: 1 }),
      at({ max_hint_level: 3 }),
      at({ is_transfer: true }),
      at({ is_transfer: true, max_hint_level: 2 }),
      at({ outcome: "incorrect" }),
      at({ outcome: "partially_correct" }),
    ]);
    expect(s).toMatchObject({ counted: 7, independentCorrect: 3, helpedCorrect: 2, transferCorrect: 1, incorrect: 1, partial: 1, solutionViewed: false });
  });

  test("ignores ungradable and unverified attempts, and notices a viewed solution", () => {
    const s = summarizeEvidence([at({ outcome: "insufficient_evidence" }), at({ verification_tier: "unverified" }), at({ max_hint_level: 5 })]);
    expect(s.counted).toBe(1);
    expect(s.solutionViewed).toBe(true);
  });
});

describe("evidenceSentence", () => {
  test("reads like a sentence and pluralises", () => {
    expect(evidenceSentence(summarizeEvidence([]))).toBe("No answers counted yet.");
    expect(evidenceSentence(summarizeEvidence([at({}), at({}), at({ max_hint_level: 3 }), at({ outcome: "incorrect" })]))).toBe(
      "2 correct answers without hints, 1 correct answer with hints, 1 answer not yet correct.",
    );
  });
});

describe("remainingGaps", () => {
  test("a developing concept lists what the proficiency rule still needs", () => {
    expect(remainingGaps({ state: "DEVELOPING", attempts: [at({ max_hint_level: 3 })] })).toEqual([
      "A correct answer without hints (a nudge is fine).",
      "A correct answer to a question in a new situation, without hints.",
    ]);
  });

  test("a transfer answer alone still needs a second kind of question", () => {
    expect(remainingGaps({ state: "DEVELOPING", attempts: [at({ is_transfer: true, variant_group: "t" })] })).toEqual([
      "A second correct answer, without hints, on a different kind of question.",
    ]);
  });

  test("proficient concepts point at the review, with its date when known", () => {
    expect(remainingGaps({ state: "PROFICIENT", attempts: [], nextReviewAt: "2026-02-08T10:00:00.000Z" })[0]).toContain("due 2026-02-08");
    expect(remainingGaps({ state: "PROFICIENT", attempts: [] })[0]).toContain("7 days");
  });

  test("a viewed full solution pauses progress until an unaided answer", () => {
    const locked = remainingGaps({ state: "DEVELOPING", attempts: [at({ max_hint_level: 5 })] });
    expect(locked[0]).toContain("full solution");
    const unlocked = remainingGaps({ state: "DEVELOPING", attempts: [at({ max_hint_level: 5 }), at({})] });
    expect(unlocked.some((g) => g.includes("full solution"))).toBe(false);
  });

  test("mastered concepts have nothing missing; regressed ones need two answers back", () => {
    expect(remainingGaps({ state: "MASTERED", attempts: [] })).toEqual([]);
    expect(remainingGaps({ state: "REGRESSED", attempts: [] })).toHaveLength(1);
    expect(remainingGaps({ state: "UNKNOWN", attempts: [] })[0]).toContain("Not started");
  });
});

test("daysUntil rounds up", () => {
  expect(daysUntil("2026-01-08T00:00:00.000Z", "2026-01-01T12:00:00.000Z")).toBe(7);
  expect(daysUntil("2025-12-31T00:00:00.000Z", "2026-01-01T00:00:00.000Z")).toBe(-1);
});
