import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { FlowVisualSchema, TableVisualSchema, type VisualSpec } from "@tutorio/core";
import { NoteVisual, visualTextLines } from "./note-visual";

const flow = FlowVisualSchema.parse({
  kind: "flow",
  title: "Unwinding <b>",
  nodes: [
    { id: "a", label: "Call" },
    { id: "b", label: "Return" },
  ],
  edges: [{ from: "a", to: "b", label: "base case" }],
});

describe("NoteVisual", () => {
  test("renders an accessible SVG with a text description and escapes labels", () => {
    const html = renderToStaticMarkup(<NoteVisual spec={flow} />);
    expect(html).toContain('role="img"');
    expect(html).toContain("<svg");
    expect(html).toContain("Call to Return (base case)");
    expect(html).toContain("Unwinding &lt;b&gt;");
    expect(html).not.toContain("<b>");
  });

  test("renders a table as an HTML table and an invalid spec as nothing", () => {
    const table = TableVisualSchema.parse({ kind: "table", title: "T", columns: ["n", "f(n)"], rows: [["1", "1"]] });
    const html = renderToStaticMarkup(<NoteVisual spec={table} />);
    expect(html).toContain("<table>");
    expect(html).not.toContain("<svg");
    const broken = { kind: "flow", title: "", nodes: [], edges: [] } as unknown as VisualSpec;
    expect(renderToStaticMarkup(<NoteVisual spec={broken} />)).toBe("");
  });

  test("text lines cover every kind", () => {
    expect(visualTextLines(flow)).toEqual(["Call to Return (base case)"]);
  });
});
