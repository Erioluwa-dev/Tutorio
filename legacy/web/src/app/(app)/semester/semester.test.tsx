import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import type { ModuleRow } from "@tutorio/db";
import { SemesterSetup } from "./semester-setup";
import { SemesterCourseRow, SemesterSummaryCard } from "./semester-view";

const place = { institution: "UNILAG", institutionName: "University of Lagos (UNILAG)", programme: "Computer Science", level: 100 };
const list = <p id="the-list">COURSE LIST</p>;

function mod(over: Partial<ModuleRow> = {}): ModuleRow {
  return {
    id: "m1",
    institution: "UNILAG",
    code: "MTH101",
    title: "Elementary Mathematics I",
    units: 2,
    level: 100,
    semester: "first",
    kind: "compulsory",
    topics: ["Sets", "Complex numbers"],
    ...over,
  } as ModuleRow;
}

describe("first visit picker", () => {
  const html = renderToStaticMarkup(
    <SemesterSetup showPicker place={place} courseCount={8} units={18}>
      {list}
    </SemesterSetup>,
  );

  test("asks University, Programme, Level and Semester, each labelled, before showing the list", () => {
    expect(html).toContain("Where do you study?");
    for (const label of ["University", "Programme", "Level"]) expect(html).toContain(`>${label}</label>`);
    expect(html).toContain("<legend>Semester</legend>");
    expect(html).not.toContain("COURSE LIST");
  });

  test("the only real option is UNILAG, Computer Science, 100 level, first semester", () => {
    expect(html.match(/<option/g)).toHaveLength(3);
    expect(html).toContain(">University of Lagos (UNILAG)</option>");
    expect(html).toContain(">Computer Science</option>");
    expect(html).toContain(">100 level</option>");
    expect(html).toMatch(/<input type="radio" name="setup-semester" checked="" value="first"\/>/);
  });

  test("second semester is shown but disabled, with Coming soon", () => {
    expect(html).toMatch(/<input type="radio" disabled=""[^>]*value="second"/);
    expect(html).toContain("Coming soon");
  });

  test("says what was found from real counts, and Continue is a primary button", () => {
    expect(html).toContain("8 courses found");
    expect(html).toContain(", 18 units");
    expect(html).toMatch(/<button type="submit" class="btn btn-primary btn-block">Continue<\/button>/);
  });

  test("stores nothing: the picker fields have no names a server could read", () => {
    expect(html).not.toMatch(/<select[^>]*name=/);
    expect(html).not.toContain("action=");
  });

  test("an enrolled student goes straight to the list", () => {
    const enrolled = renderToStaticMarkup(
      <SemesterSetup showPicker={false} place={place} courseCount={8} units={18}>
        {list}
      </SemesterSetup>,
    );
    expect(enrolled).toContain("COURSE LIST");
    expect(enrolled).not.toContain("Where do you study?");
  });

  test("with no courses listed it says so instead of inventing a count", () => {
    const none = renderToStaticMarkup(
      <SemesterSetup showPicker place={place} courseCount={0} units={0}>
        {list}
      </SemesterSetup>,
    );
    expect(none).toContain("No courses are listed for this semester yet.");
  });
});

describe("my semester", () => {
  test("the forest summary card shows units and courses enrolled, with Enrol in all compulsory while one is missing", () => {
    const html = renderToStaticMarkup(<SemesterSummaryCard summary={{ enrolledCount: 2, totalCount: 8, enrolledUnits: 5, missingCompulsory: 3 }} />);
    expect(html).toContain("highlight-card");
    expect(html).toContain('<span class="num">5</span> units enrolled');
    expect(html).toContain("2 of 8 courses enrolled");
    expect(html).toContain("Enrol in all compulsory");
    const all = renderToStaticMarkup(<SemesterSummaryCard summary={{ enrolledCount: 7, totalCount: 8, enrolledUnits: 16, missingCompulsory: 0 }} />);
    expect(all).toContain("You are enrolled in every compulsory course.");
    expect(all).not.toContain("Enrol in all compulsory");
  });

  test("an enrolled course is a row link to its page with an Enrolled toggle beside it (not inside it)", () => {
    const html = renderToStaticMarkup(<SemesterCourseRow m={mod()} enrolled files={0} />);
    expect(html).toMatch(/<a class="row-link sem-course-link" href="\/semester\/m1">/);
    expect(html).toContain("MTH101");
    expect(html).toContain("2 units · Compulsory");
    expect(html).toContain("2 topics");
    expect(html).toContain('aria-pressed="true"');
    expect(html.indexOf("</a>")).toBeLessThan(html.indexOf("<button"));
  });

  test("a course the student left keeps a link while files remain, saying N files saved", () => {
    const html = renderToStaticMarkup(<SemesterCourseRow m={mod()} enrolled={false} files={1} />);
    expect(html).toContain('href="/semester/m1"');
    expect(html).toContain("1 file saved");
    expect(html).toContain('aria-pressed="false"');
  });

  test("a course the student is not in, with no files, is not a link (its page would be not-found)", () => {
    const html = renderToStaticMarkup(<SemesterCourseRow m={mod({ units: null, kind: null })} enrolled={false} files={0} />);
    expect(html).not.toContain("<a ");
    expect(html).toContain("units to be confirmed");
  });
});
