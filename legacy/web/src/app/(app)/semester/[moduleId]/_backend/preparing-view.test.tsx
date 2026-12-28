import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { PreparingView } from "./map-controls";

describe("PreparingView", () => {
  test("while busy it shows the live steps on the generating screen", () => {
    const html = renderToStaticMarkup(<PreparingView busy preparing="job-1" title="Loops" message={null} />);
    expect(html).toContain("Course building steps");
  });

  test("after polling stops the steps stay mounted beside the stop message, so the end frame (limited) can still show", () => {
    const html = renderToStaticMarkup(<PreparingView busy={false} preparing="job-1" title="Loops" message="Preparation stopped. Please try again." />);
    expect(html).toContain("Course building steps");
    expect(html).toContain("Preparation stopped");
  });

  test("with no job it shows only the message", () => {
    const html = renderToStaticMarkup(<PreparingView busy={false} preparing={null} title="Loops" message="Nope" />);
    expect(html).not.toContain("Course building steps");
    expect(html).toContain("Nope");
  });
});
