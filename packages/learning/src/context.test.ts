import { describe, expect, test } from "bun:test";
import { SESSION_STATUSES } from "@tutorio/core";
import { buildSessionContext, type ContextInput } from "./context";

const base: ContextInput = {
  status: "PRACTICE",
  mode: "learning",
  courseTitle: "Recursion",
  conceptName: "Base cases",
  masteryState: "DEVELOPING",
  purpose: "practice",
  feedbackNext: null,
  prerequisiteName: null,
  nextStepName: null,
  review: null,
};

describe("session context bar", () => {
  test("every state answers what, why and what next, in plain words", () => {
    for (const mode of ["learning", "review"] as const) {
      for (const status of SESSION_STATUSES) {
        const c = buildSessionContext({ ...base, mode, status, review: mode === "review" ? { current: 1, total: 3 } : null });
        for (const field of [c.stage, c.learning, c.why, c.next]) {
          expect(field.length).toBeGreaterThan(4);
          // No template placeholders or object dumps leak into the copy.
          expect(field).not.toMatch(/undefined|null|\[object|\$\{/);
        }
      }
    }
  });

  test("the diagnostic is framed as a check, not a test", () => {
    const c = buildSessionContext({ ...base, status: "DIAGNOSTIC" });
    expect(c.stage).toBe("Checking where to start");
    expect(c.why).toContain("Not knowing is a fine answer");
  });

  test("the prerequisite check is labelled as a quick check on foundations and names both concepts", () => {
    const c = buildSessionContext({ ...base, status: "PREREQUISITE_CHECK", prerequisiteName: "Function calls" });
    expect(c.stage).toBe("Quick check on foundations");
    expect(c.learning).toBe("Function calls");
    expect(c.why).toContain("Base cases");
  });

  test("practice, retry and transfer say different things", () => {
    const stages = (["practice", "retry", "transfer"] as const).map((purpose) => buildSessionContext({ ...base, purpose }).stage);
    expect(new Set(stages).size).toBe(3);
  });

  test("teaching explains why this concept, by mastery state", () => {
    expect(buildSessionContext({ ...base, status: "TEACHING", masteryState: "UNKNOWN" }).why).toContain("next idea in Recursion");
    expect(buildSessionContext({ ...base, status: "TEACHING", masteryState: "REGRESSED" }).why).toContain("slipped");
  });

  test("feedback says where it leads", () => {
    expect(buildSessionContext({ ...base, status: "FEEDBACK", feedbackNext: "transfer" }).next).toContain("new situation");
    expect(buildSessionContext({ ...base, status: "FEEDBACK", feedbackNext: "reteach" }).next).toContain("Another way");
  });

  test("review sessions show their position and that an answer counts either way", () => {
    const c = buildSessionContext({ ...base, mode: "review", review: { current: 2, total: 4 } });
    expect(c.stage).toBe("Review 2 of 4");
    expect(c.learning).toBe("Remembering Base cases");
    expect(c.mode).toBe("review");
    expect(buildSessionContext({ ...base, mode: "review", status: "FEEDBACK" }).why).toContain("evidence either way");
  });

  test("the mastery update names the next step when there is one", () => {
    expect(buildSessionContext({ ...base, status: "MASTERY_UPDATE", nextStepName: "Recursive calls" }).next).toBe("Next: Recursive calls.");
  });
});
