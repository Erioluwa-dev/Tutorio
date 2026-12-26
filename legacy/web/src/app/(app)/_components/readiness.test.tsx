import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { ReadinessRows, ReadinessSummary, readinessMeta } from "./readiness";

const ready = { status: "ready" as const, percent: 62, daysLeft: 3, boost: { conceptId: "k1", name: "Limits", gain: 12 } };

describe("readiness view", () => {
  test("Today lists only modules with an upcoming exam, linking to the module", () => {
    const html = renderToStaticMarkup(
      <ReadinessRows items={[
        { moduleId: "m1", code: "MTH101", readiness: ready },
        { moduleId: "m2", code: "PHY101", readiness: { status: "no_exam" } },
        { moduleId: "m3", code: "CHM101", readiness: { status: "exam_passed" } },
      ]} />,
    );
    expect(html).toContain("You&#x27;re 62% ready for MTH101");
    expect(html).toContain('href="/semester/m1"');
    expect(html).toContain("Limits");
    expect(html).not.toContain("PHY101");
    expect(html).not.toContain("CHM101");
  });

  test("Today renders nothing when no module has an upcoming exam", () => {
    expect(renderToStaticMarkup(<ReadinessRows items={[{ moduleId: "m2", code: "PHY101", readiness: { status: "no_exam" } }]} />)).toBe("");
  });

  test("meta names the days left and the biggest boost", () => {
    expect(readinessMeta(ready)).toBe("Exam in 3 days · Biggest boost: Limits (+12 points)");
    expect(readinessMeta({ status: "ready", percent: 100, daysLeft: 0, boost: null })).toBe("Exam today");
    expect(readinessMeta({ status: "ready", percent: 0, daysLeft: 1, boost: { conceptId: "a", name: "A", gain: 1 } })).toBe("Exam in 1 day · Biggest boost: A (+1 point)");
  });

  test("at 0% the headline names the start, not a verdict", () => {
    const zero = { status: "ready" as const, percent: 0, daysLeft: 5, boost: { conceptId: "k1", name: "Sets", gain: 6 } };
    const html = renderToStaticMarkup(<ReadinessRows items={[{ moduleId: "m1", code: "MTH101", readiness: zero }]} />);
    expect(html).toContain("Start building readiness for MTH101");
    expect(html).not.toContain("0% ready");
    expect(html).toContain("Biggest boost: Sets (+6 points)");
    expect(renderToStaticMarkup(<ReadinessSummary code="MTH101" readiness={zero} />)).toContain("Start building readiness for MTH101");
  });

  test("module page shows the score, or nothing without an upcoming exam", () => {
    expect(renderToStaticMarkup(<ReadinessSummary code="MTH101" readiness={ready} />)).toContain("You&#x27;re 62% ready for MTH101");
    expect(renderToStaticMarkup(<ReadinessSummary code="MTH101" readiness={{ status: "no_exam" }} />)).toBe("");
  });
});
