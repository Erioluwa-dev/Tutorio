import { describe, expect, test } from "bun:test";
// The desktop webview loads ui/outline-parse.js as a classic script; bun imports the same file as CommonJS.
import { looksLikeOutline, outlineSummary, outlineToText, parseOutline } from "../../ui/outline-parse.js";

describe("parseOutline from rich text", () => {
  test("h1 is the module and h2/h3 are its topics when h1 is the shallowest level", () => {
    const html = "<h1>Algebra</h1><h2>Linear equations</h2><h3>Slope</h3><h1>Calculus</h1><h2>Limits</h2>";
    expect(parseOutline({ html, text: "" })).toEqual({
      modules: [
        { title: "Algebra", topics: ["Linear equations", "Slope"] },
        { title: "Calculus", topics: ["Limits"] },
      ],
    });
  });

  test("the shallowest heading present is the module level, whatever its number", () => {
    const html = "<h2>Week 1</h2><h3>Variables</h3><h3>Loops</h3>";
    expect(parseOutline({ html, text: "" }).modules).toEqual([{ title: "Week 1", topics: ["Variables", "Loops"] }]);
  });

  test("strips inline tags and entities, and ignores script text", () => {
    const html = "<h1><b>R&amp;D</b> basics</h1><script>alert(1)</script><h2>Q&nbsp;1</h2>";
    expect(parseOutline({ html, text: "" }).modules).toEqual([{ title: "R&D basics", topics: ["Q 1"] }]);
  });
});

describe("parseOutline from plain text", () => {
  test("dotted numbering nests", () => {
    const text = "1. Algebra\n1.1 Equations\n1.2 Inequalities\n2. Geometry\n2.1 Angles";
    expect(parseOutline({ text }).modules).toEqual([
      { title: "Algebra", topics: ["Equations", "Inequalities"] },
      { title: "Geometry", topics: ["Angles"] },
    ]);
  });

  test("indented bullets nest", () => {
    const text = "- Programming\n  - Loops\n  - Functions\n- Databases\n    * SQL";
    expect(parseOutline({ text }).modules).toEqual([
      { title: "Programming", topics: ["Loops", "Functions"] },
      { title: "Databases", topics: ["SQL"] },
    ]);
  });

  test("markdown hashes count as levels", () => {
    expect(parseOutline({ text: "# Unit\n## Part A\n## Part B" }).modules).toEqual([{ title: "Unit", topics: ["Part A", "Part B"] }]);
  });

  test("a flat list becomes modules with no topics, and blank input gives nothing", () => {
    expect(parseOutline({ text: "Algebra\nGeometry" }).modules).toEqual([
      { title: "Algebra", topics: [] },
      { title: "Geometry", topics: [] },
    ]);
    expect(parseOutline({ text: "  \n\n" }).modules).toEqual([]);
  });

  test("a deeper line before any module goes under a catch-all module", () => {
    expect(parseOutline({ text: "  Orphan\nTop" }).modules).toEqual([
      { title: "Outline", topics: ["Orphan"] },
      { title: "Top", topics: [] },
    ]);
  });

  test("limits the size so a huge paste cannot flood the page", () => {
    const text = Array.from({ length: 500 }, (_, i) => `Module ${String(i)}`).join("\n");
    expect(parseOutline({ text }).modules.length).toBeLessThanOrEqual(50);
    expect(parseOutline({ text: "x".repeat(500) }).modules[0]?.title.length).toBeLessThanOrEqual(120);
  });
});

describe("outline summary and text", () => {
  test("summary wording matches the web Check your outline step", () => {
    expect(outlineSummary(parseOutline({ text: "" }))).toBe("No outline found yet. Headings, numbered lines or bullets work best.");
    expect(outlineSummary(parseOutline({ text: "A\n  a1" }))).toBe("Found 1 module and 1 topic. Check them below, then confirm.");
    expect(outlineSummary(parseOutline({ text: "A\nB\n  b1\n  b2" }))).toBe("Found 2 modules and 2 topics. Check them below, then confirm.");
  });

  test("outlineToText round-trips through parseOutline", () => {
    const outline = parseOutline({ text: "1. Algebra\n1.1 Equations\n2. Geometry" });
    expect(outlineToText(outline)).toBe("Algebra\n  Equations\nGeometry");
    expect(parseOutline({ text: outlineToText(outline) })).toEqual(outline);
  });
});

describe("looksLikeOutline decides when a paste opens the Check your outline step", () => {
  test("headings, nesting and fully marked lists are outlines", () => {
    expect(looksLikeOutline({ html: "<h1>A</h1><h2>b</h2>", text: "A\nb" })).toBe(true);
    expect(looksLikeOutline({ text: "1. Algebra\n1.1 Equations" })).toBe(true);
    expect(looksLikeOutline({ text: "- Loops\n- Functions" })).toBe(true);
    expect(looksLikeOutline({ text: "# Unit\n## Part" })).toBe(true);
  });

  test("ordinary prose, a single line and a flat unmarked list are left as typed", () => {
    expect(looksLikeOutline({ text: "Descriptive statistics" })).toBe(false);
    expect(looksLikeOutline({ text: "We cover means and medians.\nThen spread." })).toBe(false);
    expect(looksLikeOutline({ text: "Algebra\nGeometry" })).toBe(false);
    expect(looksLikeOutline({ text: "- only one bullet" })).toBe(false);
    expect(looksLikeOutline({ text: "" })).toBe(false);
  });
});
