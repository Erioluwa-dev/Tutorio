import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import type { Dashboard, DashboardCourse, DropStep } from "@tutorio/learning";
import { AlsoToday, daysLeft, pickStartHere, SemesterTiles, StartHereCard, type TodayModule } from "./today-view";

const NOW = Date.parse("2026-11-23T10:00:00Z");

function course(over: Partial<DashboardCourse> = {}): DashboardCourse {
  return {
    courseId: "c1",
    curriculumSlug: "recursion",
    title: "Recursion",
    status: "active",
    createdAt: "2026-11-01T00:00:00Z",
    level: null,
    targetDate: null,
    mastery: [
      { conceptId: "k1", name: "Base case", state: "PROFICIENT", latestEvent: null, strength: null },
      { conceptId: "k2", name: "Call stack", state: "DEVELOPING", latestEvent: null, strength: null },
    ],
    ...over,
  };
}

function dash(over: Partial<Dashboard> = {}): Dashboard {
  return {
    progress: {
      streak: { current: 0, longest: 0, activeToday: false, atRisk: false },
      dailyGoal: { target: 3, done: 0, met: false },
      milestones: [],
      calibrationAdvice: null,
      fading: [],
    },
    courses: [course()],
    dueReviews: [],
    weakAreas: { concepts: [], misconceptions: [] },
    recentActivity: [],
    nextRecommendedAction: null,
    resumableSessions: [],
    ...over,
  };
}

const mth: TodayModule = { id: "m1", code: "MTH101", title: "Elementary Mathematics I", units: 2, files: 0 };
const review = (conceptName: string, courseId = "c1") => ({ courseId, courseTitle: courseId === "c1" ? "Recursion" : "Loops", conceptId: conceptName, conceptName, masteryState: "PROFICIENT" as const, dueAt: "2026-11-20T00:00:00Z" });
const rec = { action: "practice", conceptId: "k2", conceptName: "Call stack", courseId: "c1", courseTitle: "Recursion", reason: "You are close.", sessionId: null, createdAt: "2026-11-22T00:00:00Z" };

describe("Start here", () => {
  test("a due review comes first, with a mint Start review button and the count as a badge", () => {
    const start = pickStartHere(dash({ dueReviews: [review("Base case"), review("Call stack")], nextRecommendedAction: rec }), [mth]);
    expect(start.kind).toBe("review");
    const html = renderToStaticMarkup(<StartHereCard start={start} />);
    expect(html).toContain("highlight-card");
    expect(html).toContain("Start here");
    expect(html).toContain('class="mint-badge">2 reviews due<');
    expect(html).toContain("Review 2 concepts");
    expect(html).toMatch(/<button type="submit" class="btn btn-accent">Start review<\/button>/);
    expect(html).toContain('href="/review"');
  });

  test("otherwise the stored recommendation, started with an accent button", () => {
    const start = pickStartHere(dash({ nextRecommendedAction: rec }), []);
    expect(start).toMatchObject({ kind: "step", courseId: "c1", conceptId: "k2", heading: "Practice Call stack" });
    const html = renderToStaticMarkup(<StartHereCard start={start} />);
    expect(html).toContain("You are close.");
    expect(html).toContain('name="targetConceptId" value="k2"');
    expect(html).toContain('class="btn btn-accent">Start this step<');
  });

  const dropStep: DropStep = { dropId: "d1", moduleId: "m1", title: "Tue 3 Dec", next: { conceptId: "k9", name: "Graphs", kind: "overlay" } };

  test("a class with something left is offered when nothing else is, and links to the class page (CD-006)", () => {
    for (const dashboard of [null, dash()]) {
      const start = pickStartHere(dashboard, [], dropStep);
      expect(start).toMatchObject({ kind: "drop", dropId: "d1", conceptName: "Graphs", overlay: true });
      const html = renderToStaticMarkup(<StartHereCard start={start} />);
      expect(html).toContain("Continue your Tue 3 Dec class");
      expect(html).toContain('href="/semester/m1/drops/d1"');
    }
  });

  test("a class never outranks a due review, the stored recommendation or an open session (CD-006)", () => {
    expect(pickStartHere(dash({ dueReviews: [review("Base case")], nextRecommendedAction: rec }), [mth], dropStep).kind).toBe("review");
    expect(pickStartHere(dash({ nextRecommendedAction: rec }), [mth], dropStep).kind).toBe("step");
    const session = { sessionId: "s2", courseId: "c1", courseTitle: "Recursion", mode: "learning" as const, status: "ACTIVE", conceptId: "k1", conceptName: "Base case", startedAt: "2026-11-23T08:00:00Z" };
    expect(pickStartHere(dash({ resumableSessions: [session] }), [], dropStep).kind).toBe("resume");
    expect(pickStartHere(dash({ nextRecommendedAction: rec }), [mth], null).kind).toBe("step");
  });

  test("an open session for the recommendation is resumed rather than restarted", () => {
    const session = { sessionId: "s1", courseId: "c1", courseTitle: "Recursion", mode: "learning" as const, status: "PAUSED", conceptId: "k2", conceptName: "Call stack", startedAt: "2026-11-22T00:00:00Z" };
    const start = pickStartHere(dash({ nextRecommendedAction: { ...rec, sessionId: "s1" }, resumableSessions: [session] }), []);
    expect(start.kind).toBe("resume");
    expect(renderToStaticMarkup(<StartHereCard start={start} />)).toContain('href="/learn/s1"');
  });

  test("with no recommendation stored yet, an open session is picked up", () => {
    const session = { sessionId: "s2", courseId: "c1", courseTitle: "Recursion", mode: "learning" as const, status: "ACTIVE", conceptId: "k1", conceptName: "Base case", startedAt: "2026-11-23T08:00:00Z" };
    const start = pickStartHere(dash({ resumableSessions: [session] }), []);
    expect(start).toMatchObject({ kind: "resume", sessionId: "s2", heading: "Continue Base case" });
  });

  test("an active prerequisite offer resumes its course even after a newer session records a recommendation", () => {
    const origin = {
      sessionId: "offer", courseId: "c1", courseTitle: "Recursion", mode: "learning" as const, status: "TEACHING",
      conceptId: "k1", conceptName: "Base case", startedAt: "2026-11-22T08:00:00Z",
    };
    const newer = {
      sessionId: "newer", courseId: "c1", courseTitle: "Recursion", mode: "learning" as const, status: "PRACTICE",
      conceptId: "k2", conceptName: "Call stack", startedAt: "2026-11-23T08:00:00Z",
    };
    const dashboard = dash({ nextRecommendedAction: { ...rec, sessionId: newer.sessionId }, resumableSessions: [newer, { ...origin, externalPrerequisitePending: true }] });
    expect(renderToStaticMarkup(<StartHereCard start={pickStartHere(dashboard, [])} />)).toContain('href="/learn/offer"');
    expect(pickStartHere({ ...dashboard, dueReviews: [review("Base case")] }, []).kind).toBe("review");
    expect(renderToStaticMarkup(<StartHereCard start={pickStartHere(dash({ resumableSessions: [newer, origin] }), [])} />)).toContain('href="/learn/newer"');
  });

  test("a new student with no courses and no enrolments is sent to set up the semester", () => {
    const start = pickStartHere(dash({ courses: [] }), []);
    expect(start.kind).toBe("semester");
    expect(renderToStaticMarkup(<StartHereCard start={start} />)).toMatch(/<a class="btn btn-accent" href="\/semester">Set up my semester<\/a>/);
  });

  test("an enrolled student with no topic course adds files to the first course that has none", () => {
    const start = pickStartHere(dash({ courses: [] }), [{ ...mth, files: 2 }, { ...mth, id: "m2", code: "STA111", files: 0 }]);
    expect(start).toMatchObject({ kind: "upload", module: { code: "STA111" } });
    expect(renderToStaticMarkup(<StartHereCard start={start} />)).toContain('href="/semester/m2#upload"');
  });

  test("nothing to do says so, without inventing numbers", () => {
    const done = course({ mastery: [{ conceptId: "k1", name: "Base case", state: "MASTERED", latestEvent: null, strength: null }] });
    const html = renderToStaticMarkup(<StartHereCard start={pickStartHere(dash({ courses: [done] }), [])} />);
    expect(html).toContain("You are all caught up");
    expect(html).not.toMatch(/exam|readiness|%/i);
  });

  test("still shows a start when the dashboard failed to load", () => {
    expect(pickStartHere(null, []).kind).toBe("semester");
  });
});

describe("Also today", () => {
  test("lists due reviews and courses as whole-row targets, leaving out the review already featured", () => {
    const d = dash({ courses: [course(), course({ courseId: "c2", title: "Loops" })], dueReviews: [review("Base case"), review("For loops", "c2")] });
    const start = pickStartHere(d, []);
    const html = renderToStaticMarkup(<AlsoToday dashboard={d} start={start} now={NOW} />);
    expect(html).toContain("Also today");
    expect(html).toContain("Review For loops");
    expect(html).not.toContain("Review Base case");
    expect(html).toMatch(/<button type="submit" class="row-link">/);
    expect(html).toContain('<a class="row-link" href="/courses/c1">');
    expect(html).toContain("1 of 2 concepts proficient or mastered");
    // No text links: every anchor is a row link.
    for (const a of html.match(/<a [^>]*>/g) ?? []) expect(a).toContain('class="row-link');
  });

  test("open sessions are rows with Resume", () => {
    const session = { sessionId: "s9", courseId: "c1", courseTitle: "Recursion", mode: "review" as const, status: "ACTIVE", conceptId: "k1", conceptName: "Base case", startedAt: "2026-11-22T00:00:00Z" };
    // The first open session is featured in Start here; the others are rows here.
    const d = dash({ resumableSessions: [{ ...session, sessionId: "s8", mode: "learning" }, session] });
    const html = renderToStaticMarkup(<AlsoToday dashboard={d} start={pickStartHere(d, [])} now={NOW} />);
    expect(html).not.toContain('href="/learn/s8"');
    expect(html).toContain('href="/learn/s9"');
    expect(html).toContain("Review: Recursion");
    expect(html).toContain(">Resume<");
  });

  test("target dates read as days left", () => {
    expect(daysLeft({ targetDate: "2026-11-30T10:00:00Z" }, NOW)).toBe("7 days to your target date");
    expect(daysLeft({ targetDate: null }, NOW)).toBeNull();
  });
});

describe("semester tiles", () => {
  test("each enrolled module is a compact tile linking to its course page, with its real file count", () => {
    const html = renderToStaticMarkup(<SemesterTiles modules={[mth, { ...mth, id: "m2", code: "STA111", files: 3 }]} />);
    expect(html).toContain('<a class="row-link today-tile" href="/semester/m1">');
    expect(html).toContain("No files yet");
    expect(html).toContain("3 files");
    expect(html).toContain('class="btn btn-secondary btn-sm"');
    expect(html).not.toMatch(/exam|readiness|\d+d</i);
  });

  test("without enrolments it offers to pick courses", () => {
    expect(renderToStaticMarkup(<SemesterTiles modules={[]} />)).toContain("Pick your courses");
  });
});
