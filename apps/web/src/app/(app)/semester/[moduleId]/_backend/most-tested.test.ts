import { describe, expect, test } from "bun:test";
import { readinessCounts } from "./most-tested";

describe("most-tested readiness summary", () => {
  test("counts only proficient and mastered concepts among confirmed tested concepts", () => {
    expect(readinessCounts([
      { state: "PROFICIENT" },
      { state: "MASTERED" },
      { state: "DEVELOPING" },
      { state: "REGRESSED" },
    ])).toEqual({ ready: 2, tested: 4 });
  });

  test("an empty tested concept set has no implied readiness", () => {
    expect(readinessCounts([])).toEqual({ ready: 0, tested: 0 });
  });
});
