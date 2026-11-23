import { describe, expect, test } from "bun:test";
import type { Curriculum, Question } from "./curriculum";
import { recursionCurriculum as curriculum } from "./fixtures/recursion";
import { computeMastery, countsAsEvidence, nextReviewAt, type AttemptOutcome, type MasteryAttempt, type MasteryState } from "./mastery";
import { keyServable, selectDiagnostic, selectQuestion, servableCurriculum } from "./selection";

let n = 0;
function at(outcome: AttemptOutcome, group: string, opts: { hint?: number; transfer?: boolean; keyCounts?: boolean } = {}): MasteryAttempt {
  n += 1;
  return {
    id: `a${String(n)}`,
    outcome,
    max_hint_level: opts.hint ?? 0,
    variant_group: group,
    is_transfer: opts.transfer ?? false,
    created_at: `2026-01-01T00:${String(n).padStart(2, "0")}:00Z`,
    ...(opts.keyCounts !== undefined && { key_counts: opts.keyCounts }),
  };
}
const run = (state: MasteryState, attempts: MasteryAttempt[]) => computeMastery({ concept_id: "c", current_state: state, taught: false, attempts });

describe("countsAsEvidence (E-006)", () => {
  test("one predicate: outcome, tier and key all have to count", () => {
    expect(countsAsEvidence(at("correct", "g"))).toBe(true);
    expect(countsAsEvidence(at("correct", "g", { keyCounts: true }))).toBe(true);
    expect(countsAsEvidence(at("correct", "g", { keyCounts: false }))).toBe(false);
    expect(countsAsEvidence(at("insufficient_evidence", "g"))).toBe(false);
    expect(countsAsEvidence({ ...at("correct", "g"), verification_tier: "unverified" })).toBe(false);
  });

  test("an attempt whose key does not count never changes mastery", () => {
    const unkeyed = [at("correct", "g1", { keyCounts: false }), at("correct", "g2", { transfer: true, keyCounts: false })];
    expect(run("UNKNOWN", unkeyed)).toEqual({ state: "UNKNOWN", event: null });
    expect(run("INTRODUCED", unkeyed)).toEqual({ state: "INTRODUCED", event: null });
  });

  test("non-counting incorrect answers cannot regress a concept", () => {
    const wrong = [at("incorrect", "g1", { keyCounts: false }), at("incorrect", "g2", { keyCounts: false })];
    expect(run("PROFICIENT", wrong)).toEqual({ state: "PROFICIENT", event: null });
  });

  test("counting evidence still works next to non-counting attempts", () => {
    const attempts = [at("correct", "g1"), at("correct", "g9", { transfer: true, keyCounts: false }), at("correct", "g2", { transfer: true })];
    const r = run("INTRODUCED", attempts);
    expect(r.state).toBe("PROFICIENT");
    expect(r.event?.evidence_attempt_ids).not.toContain(attempts[1]?.id);
  });

  test("a non-counting attempt cannot schedule or pass a review", () => {
    const p = [at("correct", "g1"), at("correct", "g2", { transfer: true })];
    const late: MasteryAttempt = { ...at("correct", "g3", { keyCounts: false }), created_at: "2026-02-01T00:00:00Z" };
    expect(run("PROFICIENT", [...p, late])).toEqual({ state: "PROFICIENT", event: null });
    expect(nextReviewAt("PROFICIENT", [...p, late])).toBe(nextReviewAt("PROFICIENT", p));
  });

  test("an answer after viewing a Help solution (hint 5) locks increases like a level-5 hint", () => {
    const help = at("correct", "g1", { hint: 5 });
    expect(run("INTRODUCED", [help])).toEqual({ state: "INTRODUCED", event: null });
    // A fresh independent solve afterwards unlocks.
    expect(run("INTRODUCED", [help, at("correct", "g2")]).state).toBe("DEVELOPING");
  });
});

describe("selection serves only questions whose key counts (E-006)", () => {
  const withKey = (id: string, patch: Partial<Question>): Curriculum => ({
    ...curriculum,
    questions: curriculum.questions.map((q) => (q.id === id ? { ...q, ...patch } : q)),
  });
  const base = { conceptId: "base-case", seenQuestionIds: [] as string[], seenVariantGroups: [] as string[] };

  test("legacy questions (no status) are unaffected", () => {
    expect(curriculum.questions.every(keyServable)).toBe(true);
    expect(servableCurriculum(curriculum)).toBe(curriculum);
  });

  test("a disputed question is never served in practice, diagnostics or transfer", () => {
    const c = withKey("bc-1", { key_status: "disputed" });
    expect(selectQuestion({ ...base, curriculum: c, purpose: "practice" })?.id).not.toBe("bc-1");
    expect(selectQuestion({ ...base, curriculum: c, purpose: "diagnostic" })?.id).not.toBe("bc-1");
    expect(selectDiagnostic({ curriculum: c, conceptId: "base-case" }).map((q) => q.id)).not.toContain("bc-1");
    const t = withKey("bc-t", { key_status: "proposed", key_class: "closed" });
    expect(selectQuestion({ ...base, curriculum: t, purpose: "transfer" })).toBeNull();
  });

  test("past items: only verified non-open keys are served while the open gate is off", () => {
    const status = (key_status: Question["key_status"], key_class: Question["key_class"]) =>
      selectQuestion({ ...base, curriculum: withKey("bc-1", { source: "past_paper", key_status, key_class }), purpose: "practice" })?.id;
    expect(status("verified", "closed")).toBe("bc-1");
    expect(status("verified", "open")).not.toBe("bc-1");
    expect(status("unkeyed", "closed")).not.toBe("bc-1");
    expect(status("proposed", "computable")).not.toBe("bc-1");
    expect(servableCurriculum(withKey("bc-1", { key_status: "disputed" })).questions.map((q) => q.id)).not.toContain("bc-1");
  });
});
