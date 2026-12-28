import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { FadingSoon, fadeWhen } from "./progression";

// Wednesday 2026-03-04 09:00 UTC.
const NOW = Date.parse("2026-03-04T09:00:00Z");

describe("fadeWhen", () => {
  test("says within a day when close, otherwise the weekday in the learner's time zone", () => {
    expect(fadeWhen("2026-03-04T20:00:00Z", NOW, 0)).toBe("within a day");
    expect(fadeWhen("2026-03-06T10:00:00Z", NOW, 0)).toBe("by Friday");
    // 23:00 UTC Thursday is already Friday at UTC+2.
    expect(fadeWhen("2026-03-05T23:00:00Z", NOW, 120)).toBe("by Friday");
  });
});

describe("FadingSoon", () => {
  test("lists each fading concept with its label change and a way to keep it", () => {
    const html = renderToStaticMarkup(
      <FadingSoon
        fading={[{ conceptId: "k1", conceptName: "Base case", courseId: "c1", strengthNow: 70, strengthThen: 60, crossesAt: "2026-03-06T10:00:00Z" }]}
        now={NOW}
        utcOffsetMinutes={0}
      />,
    );
    expect(html).toContain("Fading soon");
    expect(html).toContain("<strong>Base case</strong>: Strong → Getting there by Friday");
    expect(html).toContain("Keep it");
  });

  test("renders nothing when nothing is fading", () => {
    expect(renderToStaticMarkup(<FadingSoon fading={[]} now={NOW} utcOffsetMinutes={0} />)).toBe("");
  });
});
