import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { AppBar } from "./app-bar";
import { AdminPhoneLinkView, AppNavView, DESTINATIONS, isActive, isFocusedSession, TabBarView } from "./app-nav";

/** The link labels marked aria-current="page", in document order. */
function currentLabels(html: string): string[] {
  return [...html.matchAll(/<a[^>]*aria-current="page"[^>]*>([\s\S]*?)<\/a>/g)].map((m) => (m[1] ?? "").replace(/<[^>]+>/g, "").trim());
}

describe("tab bar", () => {
  test("lists Today, Semester, Review and Me, in that order, with their routes", () => {
    const html = renderToStaticMarkup(<TabBarView pathname="/dashboard" />);
    expect(DESTINATIONS.map((d) => d.label)).toEqual(["Today", "Semester", "Review", "Me"]);
    for (const href of ["/dashboard", "/semester", "/review", "/settings"]) expect(html).toContain(`href="${href}"`);
    expect(html).toContain('aria-label="Primary"');
  });

  test("marks exactly the current destination with aria-current", () => {
    const cases: [string, string][] = [
      ["/dashboard", "Today"],
      ["/semester", "Semester"],
      ["/review", "Review"],
      ["/settings", "Me"],
    ];
    for (const [pathname, label] of cases) {
      expect(currentLabels(renderToStaticMarkup(<TabBarView pathname={pathname} />))).toEqual([label]);
    }
  });

  test("keeps the parent tab active on nested pages, and none on pages outside the four", () => {
    expect(currentLabels(renderToStaticMarkup(<TabBarView pathname="/semester/mod-1" />))).toEqual(["Semester"]);
    expect(currentLabels(renderToStaticMarkup(<TabBarView pathname="/courses/abc" />))).toEqual([]);
    expect(currentLabels(renderToStaticMarkup(<TabBarView pathname={null} />))).toEqual([]);
  });

  test("does not match a route that only shares a prefix", () => {
    expect(isActive("/reviewer", "/review")).toBe(false);
    expect(isActive("/review/", "/review")).toBe(true);
  });

  test("is hidden during a learning session but back on its summary page", () => {
    expect(isFocusedSession("/learn/s1")).toBe(true);
    expect(renderToStaticMarkup(<TabBarView pathname="/learn/s1" />)).toBe("");
    expect(isFocusedSession("/learn/s1/summary")).toBe(false);
    expect(renderToStaticMarkup(<TabBarView pathname="/learn/s1/summary" />)).toContain("tab-bar");
  });

  test("hides its icons from assistive technology so each tab reads as its label", () => {
    const html = renderToStaticMarkup(<TabBarView pathname="/dashboard" />);
    expect(html).toContain('class="tab-pill" aria-hidden="true"');
  });
});

describe("top bar navigation", () => {
  test("shows the four destinations and no Admin link for students", () => {
    const html = renderToStaticMarkup(<AppNavView pathname="/review" showAdmin={false} />);
    expect(html).not.toContain('href="/admin"');
    expect(html).toContain(">Me<");
    expect(currentLabels(html)).toEqual(["Review"]);
  });

  test("adds an Admin link for admins, current on /admin", () => {
    const html = renderToStaticMarkup(<AppNavView pathname="/admin" showAdmin />);
    expect(html).toContain('href="/admin"');
    expect(currentLabels(html)).toEqual(["Admin"]);
  });

  test("the phone Admin link is a button-styled link", () => {
    const html = renderToStaticMarkup(<AdminPhoneLinkView pathname="/dashboard" />);
    expect(html).toContain('class="btn btn-secondary btn-sm app-admin-phone"');
  });

  test("the app bar renders Admin only for admins", () => {
    const student = renderToStaticMarkup(<AppBar showAdmin={false} />);
    const admin = renderToStaticMarkup(<AppBar showAdmin />);
    expect(student).not.toContain('href="/admin"');
    expect(student).not.toContain(">Settings<");
    expect(admin.match(/href="\/admin"/g)?.length).toBe(2);
    expect(admin).toContain('class="app-logo"');
  });
});
