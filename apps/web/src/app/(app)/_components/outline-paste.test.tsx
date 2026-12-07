import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { OutlinePaste, outlineSummary } from "./outline-paste";

describe("outline paste", () => {
  const html = renderToStaticMarkup(<OutlinePaste onConfirm={() => undefined} />);

  test("has a labelled textarea, a visible paste hint and a polite status region", () => {
    expect(html).toContain("Paste a course outline");
    expect(html).toContain("Ctrl+V");
    expect(html).toMatch(/<textarea[^>]*aria-describedby="[^"]+"/);
    expect(html).toContain('role="status" aria-live="polite"');
  });

  test("shows no review step until something is pasted", () => {
    expect(html).not.toContain("Check your outline");
  });

  test("summary counts modules and topics", () => {
    expect(outlineSummary({ modules: [] })).toContain("No outline found");
    expect(outlineSummary({ modules: [{ title: "A", topics: ["x", "y"] }] })).toContain("1 module and 2 topics");
  });
});
