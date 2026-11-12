import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import Home from "../page";
import { MiniCheck } from "./mini-check";

describe("landing page", () => {
  test("leads with the mastery promise and the 5-minute check", () => {
    const html = renderToStaticMarkup(<Home />);
    expect(html).toContain("Know it, <em>or know you don&#x27;t.</em>");
    expect(html).toContain("Start with a 5-minute check");
    expect(html).toContain('href="#try"');
  });

  test("shows the real hint ladder with every rung's cost", () => {
    const html = renderToStaticMarkup(<Home />);
    expect(html).toContain("A nudge about where to look");
    expect(html).toContain("Pauses your level until a hint-free correct answer");
  });

  test("serves real bank questions to the mini check, starting with the first concept", () => {
    const html = renderToStaticMarkup(<Home />);
    expect(html).toContain("Question 1 of 3");
    expect(html).toContain("Functions");
    expect(html).toContain("I don&#x27;t know");
  });

  test("keeps the old Wispr-style chrome out", () => {
    const html = renderToStaticMarkup(<Home />);
    expect(html).not.toContain("lp-promo");
    expect(html).not.toContain("lp-marquee");
  });
});

describe("mini check", () => {
  test("renders nothing broken with no items and names the fallback start", () => {
    const html = renderToStaticMarkup(<MiniCheck items={[]} afterAll="Recursive case" />);
    expect(html).toContain("You would start at <em>Recursive case</em>");
  });
});
