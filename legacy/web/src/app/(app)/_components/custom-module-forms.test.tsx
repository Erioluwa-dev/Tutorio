import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import type { ModuleRow } from "@tutorio/db";
import { SemesterCourseRow } from "../semester/semester-view";
import { AddCustomCourseForm, DeleteCourseControl } from "./custom-module-forms";

const row: ModuleRow = {
  id: "m1",
  institution: "Uni",
  programme: "Custom",
  level: 200,
  semester: "second",
  code: "CSC999",
  title: "My course",
  units: 3,
  kind: null,
  topics: [],
  domain: "programming",
  ownerUserId: "alice",
  createdAt: new Date("2026-03-01T12:00:00Z"),
};

describe("add my own course", () => {
  test("starts as one button; opening shows the fields with levels 100 to 600 and two semesters", () => {
    expect(renderToStaticMarkup(<AddCustomCourseForm />)).toContain(">Add my own course<");
    const html = renderToStaticMarkup(<AddCustomCourseForm defaultOpen defaultInstitution="UNILAG" />);
    for (const name of ["institution", "code", "title", "level", "semester", "units"]) expect(html).toContain(`name="${name}"`);
    for (const level of ["100", "200", "300", "400", "500", "600"]) expect(html).toContain(`value="${level}"`);
    expect(html).toContain('value="first"');
    expect(html).toContain('value="second"');
    expect(html).toContain('value="UNILAG"');
    expect(html).toContain("Units (optional)");
    expect(html).not.toContain("userId");
    expect(html).not.toContain('role="alert"');
  });
});

describe("delete this course", () => {
  test("asks nothing until pressed: one quiet button, no alert", () => {
    const html = renderToStaticMarkup(<DeleteCourseControl moduleId="m1" code="CSC999" />);
    expect(html).toContain(">Delete this course<");
    expect(html).not.toContain("This cannot be undone");
    expect(html).not.toContain('role="alert"');
  });
});

describe("course rows", () => {
  test("a student's own course carries the Your course label and is always a link", () => {
    const html = renderToStaticMarkup(<SemesterCourseRow m={row} enrolled={false} files={0} custom />);
    expect(html).toContain("Your course");
    expect(html).toContain('href="/semester/m1"');
  });

  test("a catalogue course has no label", () => {
    const html = renderToStaticMarkup(<SemesterCourseRow m={{ ...row, ownerUserId: null }} enrolled files={0} />);
    expect(html).not.toContain("Your course");
  });
});
