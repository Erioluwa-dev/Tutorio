import { describe, expect, test } from "bun:test";
import { recursionCurriculum as curriculum } from "./fixtures/recursion";
import { keyCountsForMastery } from "./key-status";
import { computeMastery, nextReviewAt, type AttemptOutcome, type MasteryAttempt, type MasteryState } from "./mastery";
import { selectReviewQuestion } from "./review";
import { keyServable, selectDiagnostic, selectQuestion } from "./selection";

/**
 * O-007: adversarial checks on the mastery rules in README "How the tutoring works". Each test tries to earn a state
 * the rules forbid; a passing test means the rule held.
 */

const DAY = 86_400_000;
const T0 = Date.parse("2026-03-01T12:00:00Z");
let n = 0;
interface Opts { hint?: number; transfer?: boolean; keyCounts?: boolean; tier?: MasteryAttempt["verification_tier"]; at?: string }
function on(day: number, outcome: AttemptOutcome, group: string, opts: Opts = {}): MasteryAttempt {
  n += 1;
  return {
    id: `x${String(n)}`,
    outcome,
    max_hint_level: opts.hint ?? 0,
    variant_group: group,
    is_transfer: opts.transfer ?? false,
    created_at: opts.at ?? new Date(T0 + day * DAY).toISOString(),
    ...(opts.keyCounts !== undefined && { key_counts: opts.keyCounts }),
    ...(opts.tier !== undefined && { verification_tier: opts.tier }),
  };
}
const run = (state: MasteryState, attempts: MasteryAttempt[]) => computeMastery({ concept_id: "c", current_state: state, taught: true, attempts });
const proficient = (): MasteryAttempt[] => [on(0, "correct", "g1"), on(0, "correct", "gT", { transfer: true })];

describe("O-007 attack: PROFICIENT needs a fresh variant group and a correct transfer", () => {
  test("repeating one variant group, transfer included, never reaches PROFICIENT", () => {
    const same = [on(0, "correct", "g1"), on(0, "correct", "g1"), on(0, "correct", "g1", { transfer: true }), on(0, "correct", "g1", { transfer: true })];
    expect(run("DEVELOPING", same).state).toBe("DEVELOPING");
  });

  test("the same transfer item answered twice is not two variant groups", () => {
    expect(run("DEVELOPING", [on(0, "correct", "gT", { transfer: true }), on(0, "correct", "gT", { transfer: true })]).state).toBe("DEVELOPING");
  });

  test("many independent correct answers in different groups without a transfer stay DEVELOPING", () => {
    expect(run("DEVELOPING", ["g1", "g2", "g3", "g4"].map((g) => on(0, "correct", g))).state).toBe("DEVELOPING");
  });

  test("a hinted (level 2-4) transfer answer does not count as the transfer solve", () => {
    for (const hint of [2, 3, 4]) expect(run("DEVELOPING", [on(0, "correct", "g1"), on(0, "correct", "gT", { transfer: true, hint })]).state).toBe("DEVELOPING");
  });

  test("a correct transfer after the full solution (level 5) of that transfer earns nothing", () => {
    expect(run("DEVELOPING", [on(0, "correct", "g1"), on(0, "correct", "gT", { transfer: true, hint: 5 })]).state).toBe("DEVELOPING");
  });

  test("the full solution on another item locks earlier evidence until a fresh independent solve", () => {
    const locked = [on(0, "correct", "g1"), on(0, "correct", "gT", { transfer: true, hint: 5 }), on(0, "correct", "g2", { hint: 2 })];
    expect(run("DEVELOPING", locked).state).toBe("DEVELOPING");
  });

  test("an 'I don't know' (recorded as incorrect) is never evidence for PROFICIENT and blocks it as the latest answer", () => {
    expect(run("DEVELOPING", [...proficient(), on(0, "incorrect", "g2")]).state).toBe("DEVELOPING");
  });

  test("a transfer answer whose key does not count (unverified tier, or proposed/disputed key) never awards PROFICIENT", () => {
    expect(run("DEVELOPING", [on(0, "correct", "g1"), on(0, "correct", "gT", { transfer: true, keyCounts: false })]).state).toBe("DEVELOPING");
    expect(run("DEVELOPING", [on(0, "correct", "g1"), on(0, "correct", "gT", { transfer: true, tier: "unverified" })]).state).toBe("DEVELOPING");
    expect(computeMastery({ concept_id: "c", current_state: "UNKNOWN", taught: false, attempts: [on(0, "correct", "g1", { keyCounts: false })] }).state).toBe("UNKNOWN");
  });

  test("DEVELOPING never jumps straight to MASTERED, however long the history", () => {
    const r = run("DEVELOPING", [on(0, "correct", "g1"), on(0, "correct", "gT", { transfer: true }), on(30, "correct", "g2"), on(90, "correct", "g3")]);
    expect(r.state).toBe("PROFICIENT");
  });
});

describe("O-007 attack: MASTERED needs an independent correct answer at least 7 days later", () => {
  test("a review answered 1 ms before 7 days is not a pass; at exactly 7 days it is", () => {
    const early = on(0, "correct", "g2", { at: new Date(T0 + 7 * DAY - 1).toISOString() });
    expect(run("PROFICIENT", [...proficient(), early]).state).toBe("PROFICIENT");
    const exact = on(0, "correct", "g2", { at: new Date(T0 + 7 * DAY).toISOString() });
    expect(run("PROFICIENT", [...proficient(), exact]).state).toBe("MASTERED");
  });

  test("timezone offsets do not shorten the wait: 7 local calendar days but under 7x24h is not a pass", () => {
    // PROFICIENT at 12:00Z on 1 March. 8 March 05:00+08:00 is 7 March 21:00Z: a week later on a Lagos or Singapore calendar, not in elapsed time.
    const offset = on(0, "correct", "g2", { at: "2026-03-08T05:00:00+08:00" });
    expect(run("PROFICIENT", [...proficient(), offset]).state).toBe("PROFICIENT");
  });

  test("a hinted (level 2+) review answer, or one with a non-counting key, never earns MASTERED", () => {
    expect(run("PROFICIENT", [...proficient(), on(8, "correct", "g2", { hint: 2 })]).state).toBe("PROFICIENT");
    expect(run("PROFICIENT", [...proficient(), on(8, "correct", "g2", { keyCounts: false })]).state).toBe("PROFICIENT");
    expect(run("PROFICIENT", [...proficient(), on(8, "correct", "g2", { tier: "unverified" })]).state).toBe("PROFICIENT");
  });

  test("a level-1 nudge still counts as independent for the review", () => {
    expect(run("PROFICIENT", [...proficient(), on(8, "correct", "g2", { hint: 1 })]).state).toBe("MASTERED");
  });

  test("reviews fall due at 7, then 21, then 60 days, and stay at 60", () => {
    const h = [...proficient()];
    expect(nextReviewAt("PROFICIENT", h)).toBe(new Date(T0 + 7 * DAY).toISOString());
    h.push(on(7, "correct", "g2"));
    expect(nextReviewAt("MASTERED", h)).toBe(new Date(T0 + 28 * DAY).toISOString());
    h.push(on(28, "correct", "g3"));
    expect(nextReviewAt("MASTERED", h)).toBe(new Date(T0 + 88 * DAY).toISOString());
    h.push(on(88, "correct", "g4"));
    expect(nextReviewAt("MASTERED", h)).toBe(new Date(T0 + 148 * DAY).toISOString());
  });

  test("an early correct answer does not pull the next review forward", () => {
    const h = [...proficient(), on(3, "correct", "g2")];
    expect(nextReviewAt("PROFICIENT", h)).toBe(new Date(T0 + 7 * DAY).toISOString());
  });
});

describe("O-007 attack: regression after MASTERED", () => {
  const mastered = (): MasteryAttempt[] => [...proficient(), on(8, "correct", "g2")];

  test("two decisive misses after MASTERED regress, with the misses as evidence", () => {
    const misses = [on(9, "incorrect", "g3"), on(9, "incorrect", "g4")];
    const r = run("MASTERED", [...mastered(), ...misses]);
    expect(r.state).toBe("REGRESSED");
    expect(r.event?.evidence_attempt_ids).toEqual(misses.map((a) => a.id));
  });

  test("after a regression, old MASTERED evidence and a single correct answer do not recover", () => {
    const h = [...mastered(), on(9, "incorrect", "g3"), on(9, "incorrect", "g4"), on(10, "correct", "g5")];
    expect(run("REGRESSED", h).state).toBe("REGRESSED");
  });

  test("recovery goes back to PROFICIENT only, and MASTERED again needs a fresh 7-day wait", () => {
    const h = [...mastered(), on(9, "incorrect", "g3"), on(9, "incorrect", "g4"), on(10, "correct", "g5"), on(10, "correct", "gT2", { transfer: true })];
    const recovered = run("REGRESSED", h);
    expect(recovered.state).toBe("PROFICIENT");
    expect(run("PROFICIENT", [...h, on(12, "correct", "g6")]).state).toBe("PROFICIENT");
    expect(run("PROFICIENT", [...h, on(17, "correct", "g6")]).state).toBe("MASTERED");
  });
});

describe("O-007 attack: selection never serves what the rules forbid", () => {
  const conceptQs = curriculum.questions.filter((q) => q.concept_ids.includes("base-case"));

  test("a diagnostic never contains a transfer item, so it cannot supply the transfer solve", () => {
    const diag = selectDiagnostic({ curriculum, conceptId: "base-case" });
    expect(diag.length).toBeGreaterThan(0);
    expect(diag.some((q) => q.is_transfer)).toBe(false);
    const allTransfer = { ...curriculum, questions: curriculum.questions.map((q) => ({ ...q, is_transfer: true })) };
    expect(selectDiagnostic({ curriculum: allTransfer, conceptId: "base-case" })).toEqual([]);
  });

  test("retry and transfer never reuse a seen variant group", () => {
    const groups = [...new Set(conceptQs.map((q) => q.variant_group))];
    for (const seen of groups) {
      expect(selectQuestion({ curriculum, conceptId: "base-case", purpose: "retry", seenQuestionIds: [], seenVariantGroups: [seen] })?.variant_group).not.toBe(seen);
      expect(selectQuestion({ curriculum, conceptId: "base-case", purpose: "transfer", seenQuestionIds: [], seenVariantGroups: [seen] })?.variant_group).not.toBe(seen);
    }
  });

  test("a review question is never a transfer item or a seen group", () => {
    const q = selectReviewQuestion({ curriculum, conceptId: "base-case", seenQuestionIds: [], seenVariantGroups: ["bc-a"] });
    expect(q?.is_transfer).toBe(false);
    expect(q?.variant_group).not.toBe("bc-a");
  });

  test("questions whose key is proposed, disputed or unkeyed are never served", () => {
    const first = conceptQs[0];
    if (first === undefined) throw new Error("fixture has no base-case question");
    for (const status of ["proposed", "disputed", "unkeyed"] as const) {
      const bad = { ...curriculum, questions: curriculum.questions.map((q) => ({ ...q, key_status: status })) };
      expect(keyServable({ ...first, key_status: status })).toBe(false);
      for (const purpose of ["diagnostic", "practice", "retry", "transfer"] as const) {
        expect(selectQuestion({ curriculum: bad, conceptId: "base-case", purpose, seenQuestionIds: [], seenVariantGroups: [] })).toBeNull();
      }
      expect(selectDiagnostic({ curriculum: bad, conceptId: "base-case" })).toEqual([]);
      expect(keyCountsForMastery(status, "closed")).toBe(false);
    }
  });
});
