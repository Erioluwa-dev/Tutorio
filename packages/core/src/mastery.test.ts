import { describe, expect, test } from "bun:test";
import { computeMastery, type AttemptOutcome, type MasteryAttempt, type MasteryState } from "./mastery";

let n = 0;
function at(outcome: AttemptOutcome, group = "g1", opts: { hint?: number; transfer?: boolean; id?: string } = {}): MasteryAttempt {
  n += 1;
  return { id: opts.id ?? `a${String(n)}`, outcome, max_hint_level: opts.hint ?? 0, variant_group: group, is_transfer: opts.transfer ?? false, created_at: `2026-01-01T00:00:${String(n).padStart(2, "0")}Z` };
}
const run = (state: MasteryState, attempts: MasteryAttempt[], taught = false) =>
  computeMastery({ concept_id: "c", current_state: state, taught, attempts });

describe("computeMastery", () => {
  test("no evidence stays UNKNOWN", () => {
    expect(run("UNKNOWN", [])).toEqual({ state: "UNKNOWN", event: null });
  });

  test("taught moves to INTRODUCED", () => {
    const r = run("UNKNOWN", [], true);
    expect(r.state).toBe("INTRODUCED");
    expect(r.event?.rule).toBe("introduced.taught_or_attempted");
  });

  test("an incorrect attempt moves to INTRODUCED", () => {
    expect(run("UNKNOWN", [at("incorrect")]).state).toBe("INTRODUCED");
  });

  test("insufficient_evidence is ignored entirely", () => {
    expect(run("UNKNOWN", [at("insufficient_evidence")])).toEqual({ state: "UNKNOWN", event: null });
  });

  test("first correct (hint 4) gives DEVELOPING", () => {
    const a = at("correct", "g1", { hint: 4 });
    const r = run("INTRODUCED", [a]);
    expect(r.state).toBe("DEVELOPING");
    expect(r.event).toEqual({ from_state: "INTRODUCED", to_state: "DEVELOPING", rule: "developing.first_correct", evidence_attempt_ids: [a.id] });
  });

  test("PROFICIENT needs two independent groups plus transfer", () => {
    const a = at("correct", "g1");
    const b = at("correct", "g2", { transfer: true });
    const r = run("DEVELOPING", [a, b]);
    expect(r.state).toBe("PROFICIENT");
    expect(r.event?.rule).toBe("proficient.two_independent_with_transfer");
    expect(r.event?.evidence_attempt_ids).toEqual([a.id, b.id]);
  });

  test("not PROFICIENT without transfer, same group, or with hints above 1", () => {
    expect(run("DEVELOPING", [at("correct", "g1"), at("correct", "g2")]).state).toBe("DEVELOPING");
    expect(run("DEVELOPING", [at("correct", "g1"), at("correct", "g1", { transfer: true })]).state).toBe("DEVELOPING");
    expect(run("DEVELOPING", [at("correct", "g1"), at("correct", "g2", { transfer: true, hint: 2 })]).state).toBe("DEVELOPING");
  });

  test("latest counted attempt incorrect blocks PROFICIENT", () => {
    const r = run("DEVELOPING", [at("correct", "g1"), at("correct", "g2", { transfer: true }), at("incorrect", "g3")]);
    expect(r.state).toBe("DEVELOPING");
  });

  test("partially_correct is ignored for the latest-attempt check", () => {
    const r = run("DEVELOPING", [at("correct", "g1"), at("correct", "g2", { transfer: true }), at("partially_correct", "g3")]);
    expect(r.state).toBe("PROFICIENT");
  });

  test("partially_correct does not break an incorrect streak", () => {
    const r = run("PROFICIENT", [at("incorrect"), at("partially_correct"), at("incorrect")]);
    expect(r.state).toBe("REGRESSED");
  });

  test("partially_correct alone does not produce DEVELOPING", () => {
    expect(run("UNKNOWN", [at("partially_correct")]).state).toBe("INTRODUCED");
  });

  test("hint level 5 never counts as correct evidence", () => {
    expect(run("INTRODUCED", [at("correct", "g1", { hint: 5 })]).state).toBe("INTRODUCED");
  });

  describe("level-5 lockout", () => {
    const earlier = (): MasteryAttempt[] => [at("correct", "g1"), at("correct", "g2", { transfer: true })];

    test("earlier correct attempts do not count after a level-5 attempt", () => {
      const r = run("INTRODUCED", [...earlier(), at("incorrect", "g3", { hint: 5 })]);
      expect(r.state).toBe("INTRODUCED");
    });

    test("an independent correct after the lock restores earlier evidence", () => {
      const prior = earlier();
      const r = run("INTRODUCED", [...prior, at("incorrect", "g3", { hint: 5 }), at("correct", "g4")]);
      expect(r.state).toBe("PROFICIENT");
      expect(r.event?.evidence_attempt_ids).toEqual(prior.map((a) => a.id));
    });

    test("a hinted (2-4) correct after the lock does not unlock", () => {
      expect(run("INTRODUCED", [...earlier(), at("correct", "g3", { hint: 5 }), at("correct", "g4", { hint: 3 })]).state).toBe("INTRODUCED");
    });

    test("state does not decrease when evidence is hidden", () => {
      expect(run("DEVELOPING", [...earlier(), at("correct", "g3", { hint: 5 })])).toEqual({ state: "DEVELOPING", event: null });
    });
  });

  describe("regression", () => {
    test("two consecutive incorrect after PROFICIENT", () => {
      const a = at("incorrect"), b = at("incorrect");
      const r = run("PROFICIENT", [at("correct"), a, b]);
      expect(r.event).toEqual({ from_state: "PROFICIENT", to_state: "REGRESSED", rule: "regressed.two_consecutive_incorrect", evidence_attempt_ids: [a.id, b.id] });
    });

    test("one incorrect keeps PROFICIENT; a correct between resets", () => {
      expect(run("PROFICIENT", [at("incorrect")]).state).toBe("PROFICIENT");
      expect(run("PROFICIENT", [at("incorrect"), at("correct"), at("incorrect")]).state).toBe("PROFICIENT");
    });

    test("MASTERED is kept unless REGRESSED fires", () => {
      expect(run("MASTERED", [at("correct")]).state).toBe("MASTERED");
      expect(run("MASTERED", [at("incorrect"), at("incorrect")]).state).toBe("REGRESSED");
    });

    test("REGRESSED stays REGRESSED and never drops to DEVELOPING", () => {
      const hist = [at("incorrect"), at("incorrect")];
      expect(run("REGRESSED", hist)).toEqual({ state: "REGRESSED", event: null });
      expect(run("REGRESSED", [...hist, at("correct", "g9")]).state).toBe("REGRESSED");
    });

    test("old pre-regression evidence does not recover", () => {
      const old = [at("correct", "g1"), at("correct", "g2", { transfer: true })];
      expect(run("REGRESSED", [...old, at("incorrect"), at("incorrect")]).state).toBe("REGRESSED");
    });

    test("recovery via the PROFICIENT rule on post-regression attempts", () => {
      const old = [at("correct", "g1"), at("correct", "g2", { transfer: true }), at("incorrect"), at("incorrect")];
      const a = at("correct", "g3"), b = at("correct", "g4", { transfer: true });
      const r = run("REGRESSED", [...old, a, b]);
      expect(r.state).toBe("PROFICIENT");
      expect(r.event?.rule).toBe("proficient.recovered_after_regression");
      expect(r.event?.evidence_attempt_ids).toEqual([a.id, b.id]);
    });
  });

  test("MASTERED is never produced", () => {
    const many = [at("correct", "g1"), at("correct", "g2", { transfer: true }), at("correct", "g3")];
    expect(run("PROFICIENT", many).state).toBe("PROFICIENT");
  });
});
