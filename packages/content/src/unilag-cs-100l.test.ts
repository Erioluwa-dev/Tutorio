import { describe, expect, test } from "bun:test";
import { unilagCs100FirstSemester } from "./unilag-cs-100l";

describe("UNILAG CS 100 level, first semester", () => {
  test("has the eight modules from the planning table, 18 units in all", () => {
    expect(unilagCs100FirstSemester).toHaveLength(8);
    expect(unilagCs100FirstSemester.reduce((n, m) => n + (m.units ?? 0), 0)).toBe(18);
    expect(unilagCs100FirstSemester.map((m) => m.code)).toEqual([
      "GST111", "MTH101", "PHY101", "PHY107", "STA111", "COS101", "LAG-CSC103", "LAG-CYB105",
    ]);
  });

  test("codes are unique and every module belongs to the same institution, programme, level and semester", () => {
    const codes = unilagCs100FirstSemester.map((m) => m.code);
    expect(new Set(codes).size).toBe(codes.length);
    for (const m of unilagCs100FirstSemester) {
      expect([m.institution, m.programme, m.level, m.semester]).toEqual(["UNILAG", "Computer Science", 100, "first"]);
    }
  });

  test("every module has a title, a domain and at least one topic, with no blank or repeated topics", () => {
    for (const m of unilagCs100FirstSemester) {
      expect(m.title.trim()).not.toBe("");
      expect(m.domain.trim()).not.toBe("");
      expect(m.topics.length).toBeGreaterThan(0);
      expect(m.topics.every((t) => t.trim() === t && t !== "")).toBe(true);
      expect(new Set(m.topics).size).toBe(m.topics.length);
    }
  });

  test("only the elective is LAG-CYB105", () => {
    const elective = unilagCs100FirstSemester.filter((m) => m.kind === "elective").map((m) => m.code);
    expect(elective).toEqual(["LAG-CYB105"]);
  });
});
