import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { formatWhen, type RunView } from "@/lib/run-steps";
import { GeneratingScreen } from "./generating-screen";
import { RunSteps } from "./run-steps";

const base: RunView = { steps: [], lastSeq: 0, paused: null, providerFailed: false, limited: null, ended: null };
const counts = { done: 9, total: 9, passed: 9, failed: 0 };
const render = (over: Partial<RunView>, failure: string | null = null): string => renderToStaticMarkup(<RunSteps run={{ ...base, ...over }} failure={failure} />);

describe("run steps (student view)", () => {
  test("before any event it says it is getting started, as a labelled list", () => {
    const html = render({});
    expect(html).toContain('aria-label="Course building steps"');
    expect(html).toContain("Getting started");
  });

  test("a caller can name the list for what it builds", () => {
    const html = renderToStaticMarkup(<RunSteps run={base} failure={null} label="Study pack steps" />);
    expect(html).toContain('aria-label="Study pack steps"');
    expect(html).not.toContain("Course building steps");
  });

  test("shows plain-language step rows with their state as words", () => {
    const html = render({
      steps: [
        { runId: "a", stage: "recompute", state: "succeeded", counts, children: [] },
        { runId: "b", stage: "independent_solve", state: "running", counts: { done: 0, total: 9 }, children: [] },
        { runId: "c", stage: "write_questions", state: "failed", counts: { done: 0, total: 3 }, children: [] },
      ],
    });
    expect(html).toContain("Recomputed every maths answer · 9 of 9");
    expect(html).toContain("Done");
    expect(html).toContain("Working");
    expect(html).toContain("Failed");
    expect(html).not.toContain("independent_solve");
    expect(html).not.toContain("recompute<");
  });

  test("nested note steps show as sub-steps in a nested list", () => {
    const html = render({
      steps: [
        {
          runId: "n",
          stage: "notes",
          state: "running",
          counts: { done: 0, total: 3 },
          children: [
            { runId: "p", stage: "notes_plan", state: "succeeded", counts: { done: 1, total: 1, passed: 1 }, children: [] },
            { runId: "s", stage: "notes_section", state: "running", counts: { done: 0, total: 3 }, children: [] },
          ],
        },
      ],
    });
    expect(html).toContain("Planning the notes");
    expect(html).toMatch(/<ol class="run-substeps"[^>]*aria-label="Parts of: Writing your notes"/);
    expect(html.indexOf("Writing your notes")).toBeLessThan(html.indexOf("Planning the notes"));
  });

  test("a paused provider says it is waiting and when it will retry", () => {
    const retryAt = "2026-01-01T10:15:00.000Z";
    const html = render({ paused: { retryAt } });
    expect(html).toContain('role="status"');
    expect(html).toContain(`Waiting for the AI service, we&#x27;ll retry at ${formatWhen(retryAt)}`);
  });

  test("credits_limited shows the Limited state with the shortfall and when credits free up", () => {
    const at = "2026-01-01T12:00:00.000Z";
    const html = render({ ended: "failed", limited: { shortfall: 40, nextAvailableAt: at } });
    expect(html).toContain("Limited");
    expect(html).toContain("40 credits");
    expect(html).toContain(formatWhen(at));
  });

  test("limited with no known time still says credits free up as earlier work ages out", () => {
    const html = render({ ended: "failed", limited: { shortfall: 1, nextAvailableAt: null } });
    expect(html).toContain("1 credit ");
    expect(html).toContain("free up");
  });

  test("a provider that ran out of retries says nothing was lost", () => {
    const html = render({ ended: "failed", providerFailed: true });
    expect(html).toContain("couldn&#x27;t reach the AI service");
  });

  test("a refused or lost stream is announced", () => {
    expect(render({}, "We lost track of the progress.")).toContain('role="alert"');
  });

  test("never shows vendor, tier or tool wording", () => {
    const html = render({ steps: [{ runId: "a", stage: "mystery", state: "running", counts: { done: 0, total: 1 }, children: [] }] });
    for (const banned of ["mystery", "gemini", "openrouter", "tier", "tool"]) expect(html.toLowerCase()).not.toContain(banned);
  });
});

describe("generating screen with a job", () => {
  test("follows the job's steps instead of the timed outline", () => {
    const html = renderToStaticMarkup(<GeneratingScreen topic="Newton's laws" authored={false} jobId="job-1" />);
    expect(html).toContain("Building your course");
    expect(html).toContain("Course building steps");
    expect(html).not.toContain('aria-current="step"');
  });
});
