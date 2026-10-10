import { describe, expect, test } from "bun:test";
import { approveTemplate, solveTemplate } from "@tutorio/core";
import { CONSTANTS_TABLE, FORMULAS, PERIODIC_TABLE } from "./formulas";

describe("formula library", () => {
  test("has a spread across the three subjects", () => {
    expect(FORMULAS.length).toBeGreaterThanOrEqual(30);
    for (const subject of ["maths", "physics", "chemistry"] as const) {
      expect(FORMULAS.filter((f) => f.subject === subject).length).toBeGreaterThanOrEqual(5);
    }
  });

  test("ids are unique and match their template", () => {
    expect(new Set(FORMULAS.map((f) => f.id)).size).toBe(FORMULAS.length);
    for (const f of FORMULAS) expect(f.template.id).toBe(f.id);
  });

  test("nothing ships as reviewed before a teacher has signed it off", () => {
    expect(FORMULAS.filter((f) => f.reviewed)).toEqual([]);
  });

  for (const f of FORMULAS) {
    describe(f.id, () => {
      test("passes template approval", () => {
        const result = approveTemplate(f.template);
        expect(result.problems).toEqual([]);
        expect(result.ok).toBe(true);
      });

      test("matches its hand-computed worked example", () => {
        expect(solveTemplate(f.template, f.worked_example.params).answer).toBe(f.worked_example.expected);
      });
    });
  }
});

describe("reference data", () => {
  test("periodic table covers the first 36 elements in order", () => {
    const numbers = Object.values(PERIODIC_TABLE).map((e) => e.number);
    expect(numbers).toEqual(Array.from({ length: 36 }, (_, i) => i + 1));
  });

  test("uses the masses WAEC papers use", () => {
    expect(PERIODIC_TABLE["Cl"]?.mass).toBe(35.5);
    expect(PERIODIC_TABLE["Cu"]?.mass).toBe(64);
  });

  test("constants match the values the templates assume", () => {
    expect(CONSTANTS_TABLE.g.value).toBe(9.8);
    expect(CONSTANTS_TABLE.molar_volume_stp.value).toBe(22.4);
  });
});
