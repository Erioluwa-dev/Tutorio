import { describe, expect, test } from "bun:test";
import { recursionCurriculum as curriculum } from "./fixtures/recursion";
import type { MasteryState } from "./mastery";
import { recommendNextAction } from "./next-action";

const rec = (target: string, mastery: Record<string, MasteryState>) =>
  recommendNextAction({ curriculum, targetConceptId: target, mastery });

describe("recommendNextAction", () => {
  test.each(["UNKNOWN", "INTRODUCED", "REGRESSED"] as const)("weak prerequisite (%s) triggers prerequisite_check", (s) => {
    expect(rec("base-case", { "call-stack": s })).toMatchObject({ action: "prerequisite_check", concept_id: "call-stack" });
  });

  test("UNKNOWN or INTRODUCED target is taught", () => {
    expect(rec("base-case", { "call-stack": "DEVELOPING" }).action).toBe("teach");
    expect(rec("base-case", { "call-stack": "DEVELOPING", "base-case": "INTRODUCED" }).action).toBe("teach");
  });

  test("DEVELOPING or REGRESSED target is practiced", () => {
    expect(rec("base-case", { "call-stack": "PROFICIENT", "base-case": "DEVELOPING" }).action).toBe("practice");
    expect(rec("base-case", { "call-stack": "PROFICIENT", "base-case": "REGRESSED" }).action).toBe("practice");
  });

  test("PROFICIENT advances to the next ready concept", () => {
    const r = rec("base-case", { "call-stack": "PROFICIENT", "base-case": "PROFICIENT" });
    expect(r).toMatchObject({ action: "advance", concept_id: "recursive-case" });
  });

  test("PROFICIENT with nothing left completes", () => {
    expect(rec("recursive-case", { "base-case": "PROFICIENT", "recursive-case": "PROFICIENT" }).action).toBe("complete");
  });

  test("advance skips concepts whose prerequisites are not yet DEVELOPING", () => {
    const r = rec("functions", { functions: "PROFICIENT", "call-stack": "UNKNOWN" });
    expect(r).toMatchObject({ action: "advance", concept_id: "call-stack" });
    const blocked = recommendNextAction({
      curriculum: { ...curriculum, concepts: curriculum.concepts.filter((c) => c.id === "functions" || c.id === "base-case") },
      targetConceptId: "functions",
      mastery: { functions: "PROFICIENT" },
    });
    expect(blocked.action).toBe("complete");
  });

  test("unknown target throws", () => {
    expect(() => rec("ghost", {})).toThrow();
  });

  test("a PROFICIENT concept that is due for review is reviewed before advancing", () => {
    const mastery: Record<string, MasteryState> = { "call-stack": "PROFICIENT", "base-case": "PROFICIENT" };
    expect(recommendNextAction({ curriculum, targetConceptId: "base-case", mastery, dueForReview: ["base-case"] })).toMatchObject({ action: "review", concept_id: "base-case" });
    expect(recommendNextAction({ curriculum, targetConceptId: "base-case", mastery, dueForReview: ["call-stack"] })).toMatchObject({ action: "review", concept_id: "call-stack" });
    expect(recommendNextAction({ curriculum, targetConceptId: "base-case", mastery, dueForReview: [] }).action).toBe("advance");
  });
});
