import { describe, expect, it } from "bun:test";
import { examReadiness, readinessLine } from "./readiness";

const now = new Date("2026-01-01T12:00:00Z");
const examAt = new Date("2026-01-10T08:00:00Z");

describe("examReadiness", () => {
  it("gives no score when the module has no confirmed exam", () => {
    expect(examReadiness({ examAt: null, concepts: [{ conceptId: "a", name: "A", weight: 1, state: "MASTERED" }] }, now)).toEqual({ status: "no_exam" });
  });

  it("gives no score once the exam has passed", () => {
    expect(examReadiness({ examAt: new Date("2025-12-31T12:00:00Z"), concepts: [{ conceptId: "a", name: "A", weight: 1, state: "MASTERED" }] }, now)).toEqual({ status: "exam_passed" });
  });

  it("is 0% with no mastery yet and boosts the most-tested concept", () => {
    const result = examReadiness({ examAt, concepts: [
      { conceptId: "small", name: "Small", weight: 0.2, state: "UNKNOWN" },
      { conceptId: "big", name: "Big", weight: 0.8, state: "INTRODUCED" },
    ] }, now);
    expect(result).toEqual({ status: "ready", percent: 0, daysLeft: 9, boost: { conceptId: "big", name: "Big", gain: 40 } });
  });

  it("weights DEVELOPING 0.5, PROFICIENT 0.8 and MASTERED 1.0 by past-paper weight", () => {
    const result = examReadiness({ examAt, concepts: [
      { conceptId: "d", name: "Dev", weight: 0.5, state: "DEVELOPING" },
      { conceptId: "p", name: "Prof", weight: 0.3, state: "PROFICIENT" },
      { conceptId: "m", name: "Mast", weight: 0.2, state: "MASTERED" },
    ] }, now);
    // 0.5*0.5 + 0.3*0.8 + 0.2*1 = 0.69
    expect(result.status === "ready" ? result.percent : null).toBe(69);
    // Moving Dev up one state gains 0.5*0.3 = 15 points; Prof gains 0.3*0.2 = 6.
    expect(result.status === "ready" ? result.boost : null).toEqual({ conceptId: "d", name: "Dev", gain: 15 });
  });

  it("does not change the percentage with days left", () => {
    const concepts = [{ conceptId: "a", name: "A", weight: 1, state: "PROFICIENT" as const }];
    const near = examReadiness({ examAt: new Date("2026-01-02T08:00:00Z"), concepts }, now);
    const far = examReadiness({ examAt: new Date("2026-03-02T08:00:00Z"), concepts }, now);
    expect(near.status === "ready" ? near.percent : null).toBe(80);
    expect(far.status === "ready" ? far.percent : null).toBe(80);
  });

  it("treats REGRESSED as not ready and weights equally when there is no past-paper weight", () => {
    const result = examReadiness({ examAt, concepts: [
      { conceptId: "r", name: "Reg", weight: 0, state: "REGRESSED" },
      { conceptId: "m", name: "Mast", weight: 0, state: "MASTERED" },
    ] }, now);
    expect(result).toEqual({ status: "ready", percent: 50, daysLeft: 9, boost: { conceptId: "r", name: "Reg", gain: 25 } });
  });

  it("has no boost when everything is mastered or there are no concepts", () => {
    expect(examReadiness({ examAt, concepts: [{ conceptId: "m", name: "M", weight: 1, state: "MASTERED" }] }, now)).toEqual({ status: "ready", percent: 100, daysLeft: 9, boost: null });
    expect(examReadiness({ examAt, concepts: [] }, now)).toEqual({ status: "ready", percent: 0, daysLeft: 9, boost: null });
  });
});

describe("readinessLine", () => {
  it("says how ready the learner is, and nothing without a live exam", () => {
    expect(readinessLine("MTH101", { status: "ready", percent: 62, daysLeft: 3, boost: null })).toBe("You're 62% ready for MTH101");
    expect(readinessLine("MTH101", { status: "no_exam" })).toBeNull();
    expect(readinessLine("MTH101", { status: "exam_passed" })).toBeNull();
  });
});
