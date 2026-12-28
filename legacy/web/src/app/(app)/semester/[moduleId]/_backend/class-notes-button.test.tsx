import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { ClassNotesView, type ClassNotesPhase } from "./class-notes-button";

const render = (o: { phase?: ClassNotesPhase; analysed?: boolean; hasNotes?: boolean; stale?: boolean; message?: string | null }) =>
  renderToStaticMarkup(<ClassNotesView phase={o.phase ?? "idle"} analysed={o.analysed ?? true} hasNotes={o.hasNotes ?? false} stale={o.stale ?? false} message={o.message ?? null} viewHref="/semester/m1/drops/d1/notes" onMake={() => undefined} />);

describe("class notes button", () => {
  test("is disabled with a reason until the class is analysed", () => {
    const html = render({ analysed: false });
    expect(html).toMatch(/<button[^>]*disabled/);
    expect(html).toContain("once this class has been analysed");
  });

  test("idle offers to make notes", () => {
    const html = render({});
    expect(html).toContain("Make class notes");
    expect(html).not.toMatch(/<button[^>]*disabled/);
    expect(html).not.toContain("View class notes");
  });

  test("working disables the button and announces progress with role=status", () => {
    const html = render({ phase: "working" });
    expect(html).toMatch(/<button[^>]*disabled/);
    expect(html).toContain("Making class notes...");
    expect(html).toContain('role="status"');
  });

  test("existing fresh notes show a link to view them and no rebuild", () => {
    const html = render({ phase: "ready", hasNotes: true });
    expect(html).toContain('href="/semester/m1/drops/d1/notes"');
    expect(html).toContain("View class notes");
    expect(html).not.toContain("<button");
  });

  test("stale notes keep the link and offer to make them again", () => {
    const html = render({ hasNotes: true, stale: true });
    expect(html).toContain("View class notes");
    expect(html).toContain("Your class changed — make notes again");
  });

  test("a failure shows its message with role=alert and allows another try", () => {
    const html = render({ phase: "failed", message: "We couldn't make the class notes this time. Please try again." });
    expect(html).toContain('role="alert"');
    expect(html).toContain("couldn&#x27;t make the class notes");
    expect(html).not.toMatch(/<button[^>]*disabled/);
  });
});
