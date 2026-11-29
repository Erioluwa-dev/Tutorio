import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import type { WorkingStep } from "@tutorio/core";
import { WorkingSteps, workingOf } from "./working-steps";

const STEPS: WorkingStep[] = [
  { line: 1, text: "2x+3=7", verdict: "unchecked" },
  { line: 2, text: "2x=4", verdict: "valid", from: 1 },
  { line: 3, text: "x=3", verdict: "invalid", from: 2 },
  { line: 4, text: "x=3.0", verdict: "invalid", from: 3 },
];

describe("working, checked line by line (T-010)", () => {
  test("every line has a text label as well as a symbol, so the verdict does not rest on colour", () => {
    const html = renderToStaticMarkup(<WorkingSteps steps={STEPS} />);
    expect(html).toContain("Your working, checked line by line");
    expect(html).toMatch(/class="step-unchecked"[\s\S]*?Line 1[\s\S]*?2x\+3=7[\s\S]*?Not checked/);
    expect(html).toMatch(/class="step-valid"[\s\S]*?Line 2[\s\S]*?2x=4[\s\S]*?Follows/);
    expect(html).toMatch(/Line 3[\s\S]*?x=3<\/code>[\s\S]*?Does not follow \(first problem\)/);
    // The symbols are decoration; the words carry the meaning.
    expect(html.match(/class="step-mark" aria-hidden="true"/g)).toHaveLength(4);
  });

  test("only the first line that does not follow is highlighted and named", () => {
    const html = renderToStaticMarkup(<WorkingSteps steps={STEPS} />);
    expect(html.match(/step-first-bad/g)).toHaveLength(1);
    expect(html).toMatch(/<li class="step-invalid step-first-bad" aria-current="step">/);
    expect(html).toContain("Line 3 doesn&#x27;t follow from line 2.");
    expect(html.match(/\(first problem\)/g)).toHaveLength(1);
  });

  test("working that all follows has no highlight and no problem note", () => {
    const html = renderToStaticMarkup(<WorkingSteps steps={[{ line: 1, text: "a=b", verdict: "valid" }]} />);
    expect(html).not.toContain("step-first-bad");
    expect(html).not.toContain("step-note");
    expect(renderToStaticMarkup(<WorkingSteps steps={[]} />)).toBe("");
  });

  test("reads working from a view only when it is there and well formed", () => {
    expect(workingOf({ kind: "feedback" })).toBeNull();
    expect(workingOf({ working: null })).toBeNull();
    expect(workingOf({ working: [{ line: "1", text: "x", verdict: "valid" }] })).toBeNull();
    expect(workingOf({ working: STEPS })).toEqual(STEPS);
  });
});
