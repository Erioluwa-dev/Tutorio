import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { ExtraTopicsView } from "./extra-topics";

describe("ExtraTopicsView", () => {
  test("renders nothing when the student has accepted no topics", () => {
    expect(renderToStaticMarkup(<ExtraTopicsView topics={[]} study={() => null} />)).toBe("");
  });

  test("lists each topic by name with its own study control", () => {
    const html = renderToStaticMarkup(
      <ExtraTopicsView topics={[{ conceptId: "c1", name: "Graphs" }, { conceptId: "c2", name: "Sets" }]} study={(t) => <button type="button">Study {t.name}</button>} />,
    );
    expect(html).toContain("Your extra topics");
    expect(html).toContain("Graphs");
    expect(html).toContain("Study Sets");
  });
});
