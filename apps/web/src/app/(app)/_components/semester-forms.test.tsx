import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { EnrolAllForm, EnrolToggleForm } from "./semester-forms";

describe("semester forms", () => {
  test("a course the student is not in offers Enrol as an unpressed toggle named for the course", () => {
    const html = renderToStaticMarkup(<EnrolToggleForm moduleId="m1" code="MTH101" enrolled={false} />);
    expect(html).toContain(">Enrol<");
    expect(html).toContain('aria-label="Enrolled in MTH101"');
    expect(html).toContain('aria-pressed="false"');
    expect(html).toContain('name="moduleId"');
    expect(html).toContain('value="m1"');
    expect(html).toContain("btn ");
    expect(html).not.toContain("userId");
  });

  test("an enrolled course shows Enrolled, pressed; pressing it again unenrols", () => {
    const html = renderToStaticMarkup(<EnrolToggleForm moduleId="m1" code="MTH101" enrolled />);
    expect(html).toContain(">Enrolled<");
    expect(html).toContain('aria-label="Enrolled in MTH101"');
    expect(html).toContain('aria-pressed="true"');
  });

  test("outside a list it is a plain button that says what it does", () => {
    const html = renderToStaticMarkup(<EnrolToggleForm moduleId="m1" code="MTH101" enrolled={false} toggle={false} />);
    expect(html).toContain(">Enrol in MTH101<");
    expect(html).not.toContain("aria-pressed");
  });

  test("the enrol-all button says what it does, mint inside the forest card", () => {
    expect(renderToStaticMarkup(<EnrolAllForm />)).toContain("Enrol in all compulsory");
    expect(renderToStaticMarkup(<EnrolAllForm accent />)).toContain("btn btn-accent");
  });
});
