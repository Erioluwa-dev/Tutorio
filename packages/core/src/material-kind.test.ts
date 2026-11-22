import { describe, expect, test } from "bun:test";
import { isMaterialKind, MATERIAL_KINDS, suggestMaterialKind, type MaterialKind } from "./material-kind";

const cases: [string, MaterialKind][] = [
  ["MTH101 PQ.pdf", "past_paper"],
  ["mth101_pq_2022.pdf", "past_paper"],
  ["COS101 Past Questions.docx", "past_paper"],
  ["past-papers-2019.pdf", "past_paper"],
  ["STA111 Exam 2023.pdf", "past_paper"],
  ["examination.pdf", "past_paper"],
  ["PHY101 2021-2022 session.pdf", "past_paper"],
  ["MTH101 marking scheme.pdf", "mark_scheme"],
  ["MTH101 Exam Solutions.pdf", "mark_scheme"],
  ["PQ answers.pdf", "mark_scheme"],
  ["course outline.pdf", "syllabus"],
  ["GST111 Syllabus.docx", "syllabus"],
  ["Exam Timetable 2026.pdf", "timetable"],
  ["first semester schedule.png", "timetable"],
  ["Assignment 2.pdf", "assignment"],
  ["MTH101_homework_3.docx", "assignment"],
  ["Lecture notes 2024.pdf", "notes"],
  ["exam revision notes.pdf", "notes"],
  ["COS101 week 3 slides.pdf", "notes"],
  ["scan0001.jpg", "notes"],
  ["", "notes"],
  ["C:\\Users\\me\\Desktop\\MTH101 PQ.pdf", "past_paper"],
  ["spq.pdf", "notes"],
  ["Chapter 4.pdf", "notes"],
];

describe("suggestMaterialKind", () => {
  for (const [name, kind] of cases) {
    test(`${JSON.stringify(name)} -> ${kind}`, () => {
      expect(suggestMaterialKind(name)).toBe(kind);
    });
  }

  test("is deterministic and only ever returns a known kind", () => {
    for (const [name] of cases) {
      const first = suggestMaterialKind(name);
      expect(suggestMaterialKind(name)).toBe(first);
      expect(isMaterialKind(first)).toBe(true);
    }
  });

  test("a year alone needs a plausible calendar year", () => {
    expect(suggestMaterialKind("mth101 1234.pdf")).toBe("notes");
    expect(suggestMaterialKind("mth101 2099.pdf")).toBe("notes");
    expect(suggestMaterialKind("mth101 2022.pdf")).toBe("past_paper");
  });
});

describe("isMaterialKind", () => {
  test("accepts exactly the listed kinds", () => {
    for (const k of MATERIAL_KINDS) expect(isMaterialKind(k)).toBe(true);
    for (const bad of ["", "Notes", "paper", null, undefined, 3]) expect(isMaterialKind(bad)).toBe(false);
  });
});
