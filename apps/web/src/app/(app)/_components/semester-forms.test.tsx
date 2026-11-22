import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { EnrolAllForm, EnrolToggleForm } from "./semester-forms";

describe("semester forms", () => {
  test("a course the student is not in offers Enrol, with the code in its accessible name", () => {
    const html = renderToStaticMarkup(<EnrolToggleForm moduleId="m1" code="MTH101" enrolled={false} />);
    expect(html).toContain(">Enrol<");
    expect(html).toContain('aria-label="Enrol in MTH101"');
    expect(html).toContain('name="moduleId"');
    expect(html).toContain('value="m1"');
    expect(html).not.toContain("userId");
  });

  test("an enrolled course offers Unenrol", () => {
    const html = renderToStaticMarkup(<EnrolToggleForm moduleId="m1" code="MTH101" enrolled />);
    expect(html).toContain(">Unenrol<");
    expect(html).toContain('aria-label="Unenrol from MTH101"');
  });

  test("the enrol-all button says what it does", () => {
    expect(renderToStaticMarkup(<EnrolAllForm />)).toContain("Enrol in all compulsory courses");
  });
});
