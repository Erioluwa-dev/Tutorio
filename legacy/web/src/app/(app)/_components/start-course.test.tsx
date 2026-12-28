import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { GeneratingScreen } from "./generating-screen";
import { FailurePanel, StartCourseForm } from "./start-course-form";

const noop = (): void => undefined;

describe("start-course form", () => {
  const html = renderToStaticMarkup(<StartCourseForm />);

  test("asks for topic, goal, level, confidence, target date and a domain hint, each with a label", () => {
    for (const label of [
      "What do you want to learn?",
      "What kind of subject is it? (optional)",
      "Why are you learning it?",
      "Your level",
      "How confident are you with this topic right now?",
      "Target date (optional)",
    ]) {
      expect(html).toContain(label);
    }
    for (const name of ["topic", "domainHint", "goal", "level", "selfReportedConfidence", "targetDate"]) expect(html).toMatch(new RegExp(`name="${name}"`));
    expect(html).toContain("Programming");
    expect(html).toContain("Chemistry");
  });

  test("explains what happens next, including the short check", () => {
    expect(html).toContain("What happens next");
    expect(html).toContain("about 5 minutes");
    expect(html).toContain("Use the recursion course");
  });
});

describe("start-course form with a started job", () => {
  test("shows the job's live steps in place of the form, and no timed outline", () => {
    const html = renderToStaticMarkup(<StartCourseForm initialState={{ error: null, jobId: "job-1" }} />);
    expect(html).toContain("Building your course");
    expect(html).toContain("Course building steps");
    expect(html).not.toContain('aria-current="step"');
    // The form stays mounted (hidden) so what was typed survives a failure.
    expect(html).toMatch(/<form[^>]*hidden/);
  });

  test("a failure stored by the job shows its panel with the form back", () => {
    const failure = { kind: "refused" as const, message: "We can't build a course on that one yet.", suggestions: ["projectile motion"] };
    const html = renderToStaticMarkup(<StartCourseForm initialState={{ error: "x", failure, jobId: "job-1", finished: true }} />);
    expect(html).toContain("projectile motion");
    expect(html).not.toContain("Course building steps");
    expect(html).not.toMatch(/<form[^>]*hidden/);
  });
});

describe("generating screen", () => {
  test("a new topic gets progress steps and an honest time estimate, not a percentage", () => {
    const html = renderToStaticMarkup(<GeneratingScreen topic="  Python for loops " authored={false} />);
    expect(html).toContain("Building your course");
    expect(html).toContain("Python for loops");
    for (const step of ["Planning the concepts", "Writing practice questions", "Checking every answer", "Getting your first check ready"]) expect(html).toContain(step);
    expect(html).toContain('aria-current="step"');
    expect(html).toContain("about a minute");
    expect(html).not.toContain("%");
  });

  test("the hand-written course opens with short copy", () => {
    const html = renderToStaticMarkup(<GeneratingScreen topic="recursion" authored />);
    expect(html).toContain("Opening the recursion course");
    expect(html).toContain("a few seconds");
  });
});

describe("failure states", () => {
  test("refused: friendly text and the closest supported topics as buttons", () => {
    const html = renderToStaticMarkup(
      <FailurePanel failure={{ kind: "refused", message: "We can't build a course on that one yet.", suggestions: ["Newton's second law", "projectile motion"] }} onPick={noop} onRecursion={noop} />,
    );
    expect(html).toContain('role="alert"');
    expect(html).toContain("We can&#x27;t build that one yet");
    expect(html).toContain("Closest topics we can teach");
    expect(html).toContain("Newton&#x27;s second law");
  });

  test("limited: says when to come back and that recursion and existing courses still work", () => {
    const html = renderToStaticMarkup(
      <FailurePanel failure={{ kind: "limited", message: "You've reached the limit.", resetsAt: "2026-02-03T10:00:00.000Z" }} onPick={noop} onRecursion={noop} />,
    );
    expect(html).toContain("You&#x27;ve reached today&#x27;s limit");
    expect(html).toContain("You can build another new course after");
    expect(html).toContain("Courses you already built keep working");
    expect(html).toContain("Use the recursion course instead");
  });

  test("limited without a time still says what to do", () => {
    const html = renderToStaticMarkup(<FailurePanel failure={{ kind: "limited", message: "x" }} onPick={noop} onRecursion={noop} />);
    expect(html).toContain("within 24 hours");
  });

  test("failed: reassures that nothing was lost and never shows internals", () => {
    const html = renderToStaticMarkup(<FailurePanel failure={{ kind: "failed", message: "We couldn't build a reliable course for that topic." }} onPick={noop} onRecursion={noop} />);
    expect(html).toContain("We couldn&#x27;t finish your course");
    expect(html).toContain("Nothing was lost");
    expect(html).not.toMatch(/stack|undefined|Error:/);
  });
});
