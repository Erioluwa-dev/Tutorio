import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import type { CompletedView } from "@tutorio/learning";
import { Completed } from "./paused-completed";

function render(states: CompletedView["mastery"][number]["state"][]): string {
  const view: CompletedView = {
    kind: "completed",
    sessionId: "session",
    courseId: "course",
    conceptId: "concept",
    conceptName: "Recursion",
    progress: { diagnostic: null, review: null, masteryState: states[0] ?? "UNKNOWN", concept: { position: 1, total: states.length } },
    context: { courseTitle: "Recursion", mode: "learning", stage: "Session finished", learning: "Recursion", why: "This session has ended.", next: "See what moved." },
    allowedActions: [],
    budgetExceeded: false,
    mastery: states.map((state, i) => ({ conceptId: `c${String(i)}`, name: `Concept ${String(i)}`, state })),
  };
  return renderToStaticMarkup(<Completed view={view} />);
}

describe("completed learning session", () => {
  test("an ended session with weak concepts does not claim course completion", () => {
    const html = render(["PROFICIENT", "DEVELOPING", "REGRESSED"]);
    expect(html).toContain("<h2>Session complete</h2>");
    expect(html).toContain("Some concepts still need practice");
    expect(html).not.toContain("Course complete");
    expect(html).not.toContain("worked through every concept");
  });

  test("course completion requires every concept to be proficient or mastered", () => {
    const html = render(["PROFICIENT", "MASTERED"]);
    expect(html).toContain("<h2>Course complete</h2>");
    expect(html).toContain("Scheduled reviews will check what you retain");
  });

  test("an empty mastery list does not claim course completion", () => {
    expect(render([])).toContain("<h2>Session complete</h2>");
  });
});
