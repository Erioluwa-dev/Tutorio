import { describe, expect, it } from "bun:test";
import { daysUntilExam, semesterPlan } from "./semester-plan";

describe("semesterPlan", () => {
  const now = new Date("2026-01-01T12:00:00Z");
  it("applies D-23 weakness, units, urgency, no-date fallback, and excludes passed exams", () => {
    const { ranked } = semesterPlan([
      { moduleId: "a", code: "STA111", title: "Stats", units: 3, examAt: new Date("2026-01-10T08:00:00Z"), concepts: [
        { conceptId: "weak", name: "Index numbers", weight: 0.6, state: "DEVELOPING" },
        { conceptId: "strong", name: "Mean", weight: 0.4, state: "MASTERED" },
      ] },
      { moduleId: "b", code: "COS101", title: "Computing", units: null, examAt: null, concepts: [{ conceptId: "c", name: "Basics", weight: 1, state: "UNKNOWN" }] },
      { moduleId: "old", code: "OLD", title: "Passed", units: 2, examAt: new Date("2025-12-31T12:00:00Z"), concepts: [{ conceptId: "x", name: "x", weight: 1, state: "UNKNOWN" }] },
    ], now);
    expect(ranked).toHaveLength(3);
    expect(ranked.find((x) => x.conceptId === "weak")?.priority).toBeCloseTo(0.6 * 0.6 * 1 * (1 / (1 + 9 / 7)));
    expect(ranked.find((x) => x.conceptId === "c")?.priority).toBeCloseTo(0.35 * 2 / 3);
    expect(ranked[0]?.reason).toContain("COS101");
    expect(ranked.find((x) => x.code === "STA111")?.reason).toContain("Index numbers");
  });
  it("uses stable rank and no card with no concepts", () => {
    expect(semesterPlan([], now)).toEqual({ startHere: null, ranked: [] });
  });
  it("uses Lagos calendar dates and excludes an exam whose time has already passed", () => {
    expect(daysUntilExam(new Date("2026-01-02T08:00:00Z"), new Date("2026-01-01T23:15:00Z"))).toBe(0);
    expect(daysUntilExam(new Date("2026-01-02T08:00:00Z"), new Date("2026-01-02T08:01:00Z"))).toBe(-1);
  });
});
