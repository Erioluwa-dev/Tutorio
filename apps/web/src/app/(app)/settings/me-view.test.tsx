import { describe, expect, mock, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import type { DashboardCourse } from "@tutorio/learning";

// The forms read the router only after a submit; rendering needs a stand-in outside the Next app router.
// Bun's module mocks apply to the whole run, so everything else in next/navigation stays real.
const navigation = await import("next/navigation");
void mock.module("next/navigation", () => ({ ...navigation, useRouter: () => ({ push: () => undefined, refresh: () => undefined }) }));

const { courseProgress, MeView, openQueueItems } = await import("./me-view");
type MeData = Parameters<typeof MeView>[0];

const streak = { current: 4, longest: 6, activeToday: true, atRisk: false };
const base: MeData = {
  user: { name: "ada lovelace", email: "ada@example.test" },
  progress: { streak, courses: [{ courseId: "c1", title: "Recursion", done: 2, total: 5 }] },
  modules: [{ moduleId: "m1", code: "CSC101", title: "Introduction to Computing" }],
  adminOpenItems: null,
  thinkingLevel: "auto",
};
const render = (over: Partial<MeData> = {}): string => renderToStaticMarkup(<MeView {...base} {...over} />);

describe("Me page", () => {
  test("shows the name and email from the session, with an initial instead of an avatar upload", () => {
    const html = render();
    expect(html).toContain("<h1>ada lovelace</h1>");
    expect(html).toContain("ada@example.test");
    expect(html).toContain('<span class="me-initial" aria-hidden="true">A</span>');
    expect(html).not.toContain('type="file"');
  });

  test("shows the computed streak, and nothing when there is no streak", () => {
    expect(render()).toContain("4-day streak");
    expect(render({ progress: { streak: { ...streak, current: 0 }, courses: [] } })).not.toContain("streak");
  });

  test("lists topic courses with their real progress and enrolled modules as not started", () => {
    const html = render();
    expect(html).toContain('href="/courses/c1"');
    expect(html).toContain("2 of 5 concepts proficient or mastered");
    expect(html).toContain('href="/semester/m1"');
    expect(html).toMatch(/CSC101<\/span> Introduction to Computing<\/span><span class="row-link-meta">Not started<\/span>/);
    expect(html).toMatch(/<a class="btn btn-secondary btn-sm me-all" href="\/semester">See every course<\/a>/);
  });

  test("counts proficient and mastered concepts the way Today does", () => {
    const course = {
      courseId: "c1",
      title: "T",
      mastery: [{ state: "MASTERED" }, { state: "PROFICIENT" }, { state: "DEVELOPING" }, { state: "UNKNOWN" }],
    } as unknown as DashboardCourse;
    expect(courseProgress([course])).toEqual([{ courseId: "c1", title: "T", done: 2, total: 4 }]);
  });

  test("says progress could not load instead of showing an empty list", () => {
    const html = render({ progress: null, modules: [] });
    expect(html).toContain('role="alert"');
    expect(html).not.toContain("No courses yet");
  });

  test("hides the review queue row from students", () => {
    const html = render({ adminOpenItems: null });
    expect(html).not.toContain('href="/admin"');
    expect(html).not.toContain("Review queue");
  });

  test("shows admins a forest review queue row with the real number of open items", () => {
    const html = render({ adminOpenItems: openQueueItems({ reportedQuestions: 2, contentReports: 1, flaggedQuestions: 3, pendingReviews: 1 }) });
    expect(html).toMatch(/<a class="row-link me-admin" href="\/admin">/);
    expect(html).toContain("7 items waiting");
    expect(render({ adminOpenItems: 0 })).toContain("nothing waiting");
  });

  test("keeps name, password and theme as tappable rows and sign out as a danger row", () => {
    const html = render();
    expect(html).toMatch(/<summary class="me-row"><span class="me-row-label">Name<\/span>/);
    expect(html).toMatch(/<summary class="me-row"><span class="me-row-label">Password<\/span>/);
    for (const id of ["name", "currentPassword", "newPassword", "confirmPassword"]) expect(html).toContain(`for="${id}"`);
    expect(html).toContain("Save name");
    expect(html).toContain("Change password");
    expect(html).toMatch(/<button type="button" class="me-row" aria-label="Theme">/);
    expect(html).toMatch(/<button type="button" class="me-row me-row-danger"><span class="me-row-label">Sign out<\/span><\/button>/);
  });

  test("does not offer assignment help before it is built", () => {
    expect(render()).not.toMatch(/assignment help/i);
  });

  test("offers Low, Auto and High as one radio group with the saved level checked", () => {
    const html = render({ thinkingLevel: "high" });
    expect(html).toMatch(/<fieldset[^>]*>\s*<legend[^>]*>How hard should the tutor think\?<\/legend>/);
    const radios = html.match(/<input[^>]*type="radio"[^>]*>/g) ?? [];
    expect(radios).toHaveLength(3);
    const tag = (value: string): string => radios.find((r) => r.includes(`value="${value}"`)) ?? "";
    for (const r of radios) expect(r).toContain('name="level"');
    expect(tag("high")).toContain("checked");
    expect(tag("low")).not.toContain("checked");
    expect(tag("auto")).not.toContain("checked");
  });

  test("explains each level in plain words, wired to its radio for screen readers", () => {
    const html = render();
    for (const id of ["thinking-low", "thinking-auto", "thinking-high"]) {
      expect(html).toContain(`id="${id}"`);
      expect(html).toContain(`aria-describedby="${id}-help"`);
      expect(html).toContain(`id="${id}-help"`);
    }
    expect(html).toContain("Checking your answers is the same on every level");
    for (const banned of ["model", "tier", "token", "gemini", "openrouter"]) expect(html.toLowerCase()).not.toContain(banned);
  });

  test("links to the credits view", () => {
    expect(render()).toMatch(/<a class="row-link" href="\/settings\/credits">/);
  });
});
