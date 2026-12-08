import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { OutlinePaste, OutlineReview, outlineSummary } from "./outline-paste";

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
    expect(outlineSummary({ modules: [{ title: "A", topics: ["x", "y"] }] })).toContain("1 module (limit 12) and 2 topics");
  });

  const modules = (n: number) => ({ modules: Array.from({ length: n }, (_, i) => ({ title: `M${String(i)}`, topics: [] })) });

  test("at the limit the review shows the count and the confirm button is on", () => {
    const at = renderToStaticMarkup(<OutlineReview outline={modules(12)} onUse={() => undefined} />);
    expect(at).toContain("12 of 12 modules allowed");
    expect(at).not.toContain("Trim your outline");
    expect(at).not.toMatch(/<button[^>]*disabled/);
  });

  test("over the limit the review shows the limit message and the confirm button is disabled", () => {
    const over = renderToStaticMarkup(<OutlineReview outline={modules(13)} onUse={() => undefined} />);
    expect(over).toContain("A new course can follow up to 12 modules. Trim your outline or split it into two courses.");
    expect(over).toMatch(/<button[^>]*disabled/);
    expect(outlineSummary(modules(13))).toContain("Trim your outline");
  });
});
