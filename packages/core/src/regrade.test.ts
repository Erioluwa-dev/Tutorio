import { describe, expect, test } from "bun:test";
import { correctionEvent, replayMastery } from "./regrade";
import { computeMastery } from "./mastery";
import type { MasteryAttempt } from "./mastery";

const attempt = (id: string, outcome: MasteryAttempt["outcome"], day: number, transfer = false): MasteryAttempt => ({
  id, outcome, max_hint_level: 0, variant_group: id, is_transfer: transfer, created_at: new Date(Date.UTC(2026, 0, day)).toISOString(),
});

describe("mastery replay for corrections", () => {
  test("replays ordered history so a corrected key can lower a previously proficient state", () => {
    const first = attempt("a", "correct", 1);
    const second = attempt("b", "correct", 2, true);
    const history = [first, second];
    expect(replayMastery(history, false).state).toBe("PROFICIENT");
    const corrected = replayMastery([first, { ...second, outcome: "incorrect" }], false);
    expect(corrected.state).toBe("DEVELOPING");
    expect(correctionEvent("PROFICIENT", corrected, "key_corrected", ["b"])).toMatchObject({
      from_state: "PROFICIENT", to_state: "DEVELOPING", rule: "regrade.key_corrected", evidence_attempt_ids: ["b"],
    });
  });

  test("keeps delayed review mastery when replay still supports it", () => {
    const history = [
      attempt("a", "correct", 1), attempt("b", "correct", 2, true),
      attempt("c", "correct", 10),
    ];
    expect(replayMastery(history, false).state).toBe("MASTERED");
  });

  test("does not append a correction event when replay leaves state unchanged", () => {
    const replayed = replayMastery([attempt("a", "incorrect", 1)], false);
    expect(correctionEvent("INTRODUCED", replayed, "question_retired", ["a"])).toBeNull();
  });

  test("replays the two-consecutive-error regression rule", () => {
    const history = [attempt("a", "correct", 1), attempt("b", "correct", 2, true),
      attempt("c", "incorrect", 3), attempt("d", "incorrect", 4)];
    expect(replayMastery(history, false).state).toBe("REGRESSED");
  });

  test("replay mirrors live recording by skipping the prefix ending in an assignment Help submission", () => {
    const history = [
      attempt("a", "correct", 1), attempt("b", "correct", 2, true), attempt("c", "correct", 10),
      { ...attempt("help", "incorrect", 11), max_hint_level: 5, mode: "assignment_help" as const },
    ];
    expect(replayMastery(history, false).state).toBe("MASTERED");
    expect(computeMastery({ concept_id: "c", current_state: "MASTERED", taught: false, attempts: history }).state).toBe("MASTERED");
  });
});
