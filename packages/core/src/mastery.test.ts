import { describe, expect, test } from "bun:test";
import { computeMastery, nextReviewAt, type AttemptOutcome, type MasteryAttempt, type MasteryState } from "./mastery";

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

  test("unverified attempts never count as evidence", () => {
    const a: MasteryAttempt = { ...at("correct", "g1"), verification_tier: "unverified" };
    expect(run("UNKNOWN", [a])).toEqual({ state: "UNKNOWN", event: null });
    const b: MasteryAttempt = { ...at("correct", "g2"), verification_tier: "computed" };
    expect(run("INTRODUCED", [a, b]).state).toBe("DEVELOPING");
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
});

describe("delayed review", () => {
  const DAY = 86_400_000;
  const T0 = Date.parse("2026-01-01T00:00:00Z");
  let k = 0;
  const on = (day: number, outcome: AttemptOutcome, group: string, opts: { hint?: number; transfer?: boolean } = {}): MasteryAttempt => {
    k += 1;
    return { id: `r${String(k)}`, outcome, max_hint_level: opts.hint ?? 0, variant_group: group, is_transfer: opts.transfer ?? false, created_at: new Date(T0 + day * DAY).toISOString() };
  };
  const proficient = (): MasteryAttempt[] => [on(0, "correct", "g1"), on(0.1, "correct", "g2", { transfer: true })];

  test("a correct independent attempt 7 days after PROFICIENT earns MASTERED", () => {
    const review = on(7.1, "correct", "g3");
    const r = run("PROFICIENT", [...proficient(), review]);
    expect(r.state).toBe("MASTERED");
    expect(r.event?.rule).toBe("mastered.delayed_independent_correct");
    expect(r.event?.evidence_attempt_ids).toEqual([review.id]);
  });

  test("more correct attempts on the same day never earn MASTERED", () => {
    expect(run("PROFICIENT", [...proficient(), on(0.2, "correct", "g3"), on(0.3, "correct", "g4")]).state).toBe("PROFICIENT");
  });

  test("an attempt before the 7 days are up, or one that used hints, does not earn MASTERED", () => {
    expect(run("PROFICIENT", [...proficient(), on(3, "correct", "g3")]).state).toBe("PROFICIENT");
    expect(run("PROFICIENT", [...proficient(), on(8, "correct", "g3", { hint: 2 })]).state).toBe("PROFICIENT");
    expect(run("PROFICIENT", [...proficient(), on(8, "partially_correct", "g3")]).state).toBe("PROFICIENT");
  });

  test("one failed review does not regress; two in a row do", () => {
    expect(run("PROFICIENT", [...proficient(), on(8, "incorrect", "g3")]).state).toBe("PROFICIENT");
    const r = run("PROFICIENT", [...proficient(), on(8, "incorrect", "g3"), on(8.1, "incorrect", "g4")]);
    expect(r.state).toBe("REGRESSED");
  });

  test("a late correct attempt after one failed review still earns MASTERED only if the latest attempt is not incorrect", () => {
    const a = [...proficient(), on(8, "correct", "g3"), on(9, "incorrect", "g4")];
    expect(run("PROFICIENT", a).state).toBe("PROFICIENT");
  });

  test("the review gap widens after each passed review", () => {
    const base = proficient();
    expect(nextReviewAt("PROFICIENT", base)).toBe(new Date(T0 + 0.1 * DAY + 7 * DAY).toISOString());
    const one = [...base, on(8, "correct", "g3")];
    expect(nextReviewAt("MASTERED", one)).toBe(new Date(T0 + 8 * DAY + 21 * DAY).toISOString());
    const two = [...one, on(30, "correct", "g4")];
    expect(nextReviewAt("MASTERED", two)).toBe(new Date(T0 + 30 * DAY + 60 * DAY).toISOString());
    expect(nextReviewAt("DEVELOPING", base)).toBeNull();
  });

  test("a missed review brings the concept back the next day and restarts the gap ladder", () => {
    const one = [...proficient(), on(8, "correct", "g3")];
    const missed = [...one, on(30, "incorrect", "g4")];
    expect(nextReviewAt("MASTERED", missed)).toBe(new Date(T0 + 31 * DAY).toISOString());
    const repaired = [...missed, on(31, "correct", "g5")];
    expect(nextReviewAt("MASTERED", repaired)).toBe(new Date(T0 + 38 * DAY).toISOString());
  });

  test("a pass the day after a missed review never earns MASTERED; a pass a week later does", () => {
    const missed = [...proficient(), on(7.5, "incorrect", "g3")];
    const relearned = [...missed, on(8.5, "correct", "g4")];
    expect(run("PROFICIENT", relearned).state).toBe("PROFICIENT");
    const pass = on(15.6, "correct", "g5");
    const r = run("PROFICIENT", [...relearned, pass]);
    expect(r.state).toBe("MASTERED");
    expect(r.event?.evidence_attempt_ids).toEqual([pass.id]);
  });

  test("a miss before the review is due does not move the schedule", () => {
    const early = [...proficient(), on(3, "incorrect", "g3")];
    expect(nextReviewAt("PROFICIENT", early)).toBe(new Date(T0 + 0.1 * DAY + 7 * DAY).toISOString());
  });

  test("after a regression the schedule restarts from the recovery, not the old history", () => {
    const old = [...proficient(), on(8, "correct", "g3")];
    const fail = [on(40, "incorrect", "g4"), on(40.1, "incorrect", "g5")];
    const recover = [on(41, "correct", "g6"), on(41.1, "correct", "g7", { transfer: true })];
    const all = [...old, ...fail, ...recover];
    expect(run("REGRESSED", all).state).toBe("PROFICIENT");
    expect(nextReviewAt("PROFICIENT", all)).toBe(new Date(T0 + 41.1 * DAY + 7 * DAY).toISOString());
    expect(run("PROFICIENT", all).state).toBe("PROFICIENT");
  });
});

describe("computeMastery capped at DEVELOPING (diagnostic)", () => {
  const capped = (state: MasteryState, attempts: MasteryAttempt[]) =>
    computeMastery({ concept_id: "c", current_state: state, taught: false, attempts, cap_at_developing: true });

  test("transfer plus another group gives DEVELOPING, with the first correct as evidence", () => {
    const t = at("correct", "g1", { transfer: true });
    const r = capped("UNKNOWN", [t, at("correct", "g2")]);
    expect(r).toEqual({ state: "DEVELOPING", event: { from_state: "UNKNOWN", to_state: "DEVELOPING", rule: "developing.first_correct", evidence_attempt_ids: [t.id] } });
  });

  test("never recovers REGRESSED or promotes to MASTERED; a regression still applies", () => {
    const recovery = [at("incorrect"), at("incorrect"), at("correct", "g1", { transfer: true }), at("correct", "g2")];
    expect(capped("REGRESSED", recovery)).toEqual({ state: "REGRESSED", event: null });
    expect(capped("PROFICIENT", [at("correct")]).state).toBe("PROFICIENT");
    expect(capped("PROFICIENT", [at("incorrect"), at("incorrect")]).state).toBe("REGRESSED");
  });
});
