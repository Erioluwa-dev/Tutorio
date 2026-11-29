import { describe, expect, test } from "bun:test";
import { computeBlueprint, MASTERY_ESTIMATE, studyPriority } from "./blueprint";

describe("computeBlueprint", () => {
  test("uses syllabus prior and D-23 priority when there are no papers", () => {
    const result = computeBlueprint([], ["sets", "functions"]);
    expect(result).toMatchObject({ papers: 0, basis: "syllabus_only" });
    expect(result.concepts.map((concept) => [concept.conceptId, concept.weight])).toEqual([
      ["sets", 0.5],
      ["functions", 0.5],
    ]);
    const firstPriority = result.concepts[0] === undefined ? null : studyPriority(result.concepts[0].weight, "UNKNOWN");
    expect(firstPriority).toBe(0.5);
    expect(MASTERY_ESTIMATE).toEqual({ UNKNOWN: 0, INTRODUCED: 0.1, REGRESSED: 0.3, DEVELOPING: 0.4, PROFICIENT: 0.8, MASTERED: 0.95 });
  });

  test("splits marks across concepts and fills missing marks with that paper's average", () => {
    const result = computeBlueprint([
      { questionId: "q1", conceptIds: ["sets"], marks: 8, itemType: "essay", year: 2024, paperKey: "p24" },
      { questionId: "q2", conceptIds: ["functions"], marks: 2, itemType: "mcq", year: 2024, paperKey: "p24" },
      { questionId: "q3", conceptIds: ["sets", "functions"], marks: null, itemType: "short_answer", year: 2024, paperKey: "p24" },
    ], ["sets", "functions"]);
    expect(result.basis).toBe("marks");
    expect(result.papers).toBe(1);
    expect(result.concepts.map(({ conceptId, appearances, totalMarks, markShare }) => [conceptId, appearances, totalMarks, markShare])).toEqual([
      ["sets", 2, 10.5, 0.7],
      ["functions", 2, 4.5, 0.3],
    ]);
    expect(result.concepts[0]?.weight).toBeCloseTo(0.66);
    expect(result.concepts[1]?.weight).toBeCloseTo(0.34);
    expect(result.concepts[0]?.styles).toEqual({ essay: 8, short_answer: 2.5 });
  });

  test("uses count basis and leaves unknown years after the five newest known papers", () => {
    const rows = [
      { paperKey: "p26", year: 2026, conceptIds: ["sets"], marks: null },
      { paperKey: "p25", year: 2025, conceptIds: ["functions"], marks: 10 },
      { paperKey: "p24", year: 2024, conceptIds: ["sets"], marks: null },
      { paperKey: "p23", year: 2023, conceptIds: ["functions"], marks: null },
      { paperKey: "p22", year: 2022, conceptIds: ["sets"], marks: null },
      { paperKey: "p21", year: 2021, conceptIds: ["functions"], marks: 50 },
      { paperKey: "p-unknown", year: null, conceptIds: ["sets"], marks: 50 },
    ] as const;
    const result = computeBlueprint(rows.map((row, i) => ({ ...row, questionId: `q${String(i)}`, itemType: "exact_value" })), ["sets", "functions"]);
    expect(result).toMatchObject({ papers: 5, basis: "count" });
    expect(result.concepts.map(({ conceptId, papers, appearances, totalMarks, markShare, lastYear }) => [conceptId, papers, appearances, totalMarks, markShare, lastYear])).toEqual([
      ["sets", 3, 3, 0, 0.6, 2026],
      ["functions", 2, 2, 10, 0.4, 2025],
    ]);
    expect(result.concepts.reduce((sum, concept) => sum + concept.weight, 0)).toBeCloseTo(1);
  });

  test("uses the selected-paper marked-item mean when a paper has no marks in marks mode", () => {
    const result = computeBlueprint([
      { questionId: "q1", conceptIds: ["sets"], marks: 4, itemType: "calculation", year: 2024, paperKey: "marked" },
      { questionId: "q2", conceptIds: ["functions"], marks: null, itemType: "essay", year: 2023, paperKey: "unmarked" },
    ], ["sets", "functions"]);
    expect(result.basis).toBe("marks");
    expect(result.concepts.map(({ conceptId, totalMarks, markShare }) => [conceptId, totalMarks, markShare])).toEqual([
      ["sets", 4, 0.5],
      ["functions", 4, 0.5],
    ]);
  });
});
