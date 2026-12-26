import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { AI_SIGNUP_TEXT } from "@tutorio/core";
import Home from "../page";
import { MiniCheck } from "./mini-check";

describe("landing page", () => {
  test("leads with the forest hero, the UNILAG badge and the semester promise", () => {
    const html = renderToStaticMarkup(<Home />);
    expect(html).toContain('class="lp-hero highlight-card lp-wrap"');
    expect(html).toContain('class="mint-badge">For UNILAG Computer Science 100L<');
    expect(html).toContain("Pass your semester, one topic at a time.");
  });

  test("its calls to action are real buttons to sign-up and sign-in", () => {
    const html = renderToStaticMarkup(<Home />);
    expect(html).toMatch(/<a class="btn btn-accent" href="\/sign-up">Get started free<\/a>/);
    expect(html).toMatch(/<a class="btn btn-secondary btn-sm" href="\/sign-in">Sign in<\/a>/);
    expect(html).toContain('href="#try"');
    // No bare text links for actions: every anchor outside the brand is a button.
    const anchors = [...html.matchAll(/<a ([^>]*)>/g)].map((m) => m[1] ?? "");
    for (const a of anchors.filter((x) => !x.includes("lp-brand"))) expect(a).toMatch(/class="btn /);
  });

  test("shows three value lines and the AI notice", () => {
    const html = renderToStaticMarkup(<Home />);
    expect(html.match(/<li><span class="lp-value-icon/g)?.length).toBe(3);
    expect(html).toContain(AI_SIGNUP_TEXT);
  });

  test("makes no claims about features that are not built, and invents no numbers", () => {
    const html = renderToStaticMarkup(<Home />).toLowerCase();
    for (const unbuilt of ["past question", "past paper", "mock exam", "exam plan", "assignment", "testimonial"]) expect(html).not.toContain(unbuilt);
    expect(html).not.toMatch(/\d+%/);
  });

  test("serves real bank questions to the mini check, starting with the first concept", () => {
    const html = renderToStaticMarkup(<Home />);
    expect(html).toContain("Question 1 of 3");
    expect(html).toContain("Functions");
    expect(html).toContain("I don&#x27;t know");
    expect(html).toContain('class="btn btn-secondary"');
  });
});

describe("mini check", () => {
  test("renders nothing broken with no items and names the fallback start", () => {
    const html = renderToStaticMarkup(<MiniCheck items={[]} afterAll="Recursive case" />);
    expect(html).toContain("You would start at <em>Recursive case</em>");
  });
});
