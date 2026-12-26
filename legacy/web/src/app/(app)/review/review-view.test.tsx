import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import type { DashboardDueReview, DashboardSession } from "@tutorio/learning";
import { ReviewView } from "./review-view";

const due = (courseId: string, conceptId: string): DashboardDueReview => ({
  courseId,
  courseTitle: `Course ${courseId}`,
  conceptId,
  conceptName: `Concept ${conceptId}`,
  masteryState: "PROFICIENT",
  dueAt: "2026-11-20T00:00:00Z",
});
const open: DashboardSession = { sessionId: "s1", courseId: "c1", courseTitle: "Recursion", mode: "review", status: "PAUSED", conceptId: "x", conceptName: "X", startedAt: "2026-11-20T00:00:00Z" };

describe("review page", () => {
  test("an open review is one row target to its session with a Resume label", () => {
    const html = renderToStaticMarkup(<ReviewView open={[open]} dueReviews={[]} upcoming={[]} />);
    expect(html).toMatch(/<a class="row-link" href="\/learn\/s1">[\s\S]*Paused[\s\S]*<span class="row-link-action">Resume<\/span><\/a>/);
  });

  test("starts reviews with buttons: the first course primary, the rest outlined, and course pages as buttons", () => {
    const html = renderToStaticMarkup(<ReviewView open={[]} dueReviews={[due("c1", "a"), due("c1", "b"), due("c2", "c")]} upcoming={[]} />);
    expect(html).toMatch(/<button type="submit">Start review \(2 questions\)<\/button>/);
    expect(html).toMatch(/<button type="submit" class="secondary">Start review \(1 question\)<\/button>/);
    expect(html).toContain('<a class="btn btn-quiet btn-sm" href="/courses/c1">Course page</a>');
    expect(html).not.toMatch(/<h3><a /);
  });

  test("says when the next check is when nothing is due", () => {
    const html = renderToStaticMarkup(<ReviewView open={[]} dueReviews={[]} upcoming={[{ course: "R", name: "Base cases", state: "PROFICIENT", at: "2026-12-01T00:00:00Z" }]} />);
    expect(html).toContain("Your next check is Base cases on 2026-12-01.");
  });
});
