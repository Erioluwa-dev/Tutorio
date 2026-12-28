import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { TutorChat, TutorLog, TUTOR_SUGGESTIONS } from "./tutor-chat";

const turns = [
  { from: "student" as const, text: "Why does it stop?" },
  { from: "tutor" as const, text: "What happens when n is 0?" },
  { from: "student" as const, text: "Is it the base case?" },
  { from: "tutor" as const, text: "Try it with n = 1 first." },
];

describe("Ask the tutor sheet", () => {
  const html = renderToStaticMarkup(<TutorChat sessionId="s1" conceptId="k1" conceptName="Recursion" />);

  test("a trigger button opens a modal dialog labelled by its heading", () => {
    expect(html).toMatch(/<button[^>]*aria-haspopup="dialog"[^>]*>Ask the tutor<\/button>/);
    expect(html).toMatch(/<dialog[^>]*aria-labelledby="([^"]+)-title"/);
    expect(html).toMatch(/<h2 id="[^"]+-title">Ask the tutor<\/h2>/);
  });

  test("the sheet closes by button, with a name a screen reader can use", () => {
    expect(html).toContain('aria-label="Close"');
  });

  test("keeps the composer labelled and the suggestions", () => {
    expect(html).toContain("Ask about Recursion");
    for (const s of TUTOR_SUGGESTIONS) expect(html).toContain(s);
  });

  test("a bottom sheet on phones: it reuses the report sheet's dialog styles", () => {
    expect(html).toContain("report-sheet");
    expect(html).toContain("tutor-sheet");
  });
});

describe("tutor log", () => {
  test("at most one step row per answer", () => {
    const html = renderToStaticMarkup(<TutorLog sessionId="s1" conceptId="k1" turns={turns} busy={false} />);
    expect(html.match(/an-student-step"/g)).toHaveLength(2);
  });

  test("while an answer is on its way there is one running row, and no extra row for the previous answers", () => {
    const html = renderToStaticMarkup(<TutorLog sessionId="s1" conceptId="k1" turns={turns.slice(0, 2)} busy />);
    expect(html.match(/an-student-step"/g)).toHaveLength(2);
    expect(html.match(/data-an-state="running"/g)).toHaveLength(1);
  });

  test("no tool, model or argument wording", () => {
    const html = renderToStaticMarkup(<TutorLog sessionId="s1" conceptId="k1" turns={turns} busy />);
    for (const banned of ["tool", "model", "tier", "gemini", "arguments", "bash"]) expect(html.toLowerCase()).not.toContain(banned);
  });

  test("an empty log invites a question", () => {
    expect(renderToStaticMarkup(<TutorLog sessionId="s1" conceptId="k1" turns={[]} busy={false} />)).toContain("Ask about anything on this screen.");
  });

  test("replies are announced politely and keep the report link", () => {
    const html = renderToStaticMarkup(<TutorLog sessionId="s1" conceptId="k1" turns={turns} busy={false} />);
    expect(html).toContain('aria-live="polite"');
    expect(html).toContain("Report");
  });
});
