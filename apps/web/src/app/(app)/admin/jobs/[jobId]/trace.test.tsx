import { describe, expect, mock, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import type { TraceRow } from "@tutorio/agent-ui/trace";
import { traceFlow } from "./trace-flow";
import { TraceView } from "./trace-view";

const ENV = { ADMIN_EMAILS: "admin@example.test" };
const row: TraceRow = { seq: 1, runId: "r1", parentId: null, kind: "stage", stage: "recompute", state: "succeeded", counts: { done: 3, total: 3 }, startedAt: "2026-01-01T00:00:00.000Z", finishedAt: null };

describe("raw trace access", () => {
  test("a student never gets the rows: the loader is not even called", async () => {
    const load = mock(() => Promise.resolve([row]));
    const result = await traceFlow({ session: { user: { email: "student@example.test" } }, env: ENV, jobId: "j1", load });
    expect(result).toEqual({ kind: "not-found" });
    expect(load).not.toHaveBeenCalled();
  });

  test("signed out goes to sign-in, and also loads nothing", async () => {
    const load = mock(() => Promise.resolve([row]));
    expect(await traceFlow({ session: null, env: ENV, jobId: "j1", load })).toEqual({ kind: "sign-in" });
    expect(load).not.toHaveBeenCalled();
  });

  test("an admin gets the rows for the job", async () => {
    const load = mock((_jobId: string) => Promise.resolve([row]));
    const result = await traceFlow({ session: { user: { email: "Admin@Example.test" } }, env: ENV, jobId: "j1", load });
    expect(result).toEqual({ kind: "ok", rows: [row] });
    expect(load).toHaveBeenCalledWith("j1");
  });

  test("a job id that is not a plain id is refused before loading", async () => {
    const load = mock(() => Promise.resolve([row]));
    expect(await traceFlow({ session: { user: { email: "admin@example.test" } }, env: ENV, jobId: "../x", load })).toEqual({ kind: "not-found" });
    expect(load).not.toHaveBeenCalled();
  });
});

describe("raw trace view", () => {
  test("shows the raw step codes in the agent chat, labelled as admin-only", () => {
    const html = renderToStaticMarkup(<TraceView jobId="j1" rows={[row]} />);
    expect(html).toContain("recompute");
    expect(html).toContain("Admin only");
    expect(html).toContain('<h1');
  });

  test("an empty job says so", () => {
    expect(renderToStaticMarkup(<TraceView jobId="j1" rows={[]} />)).toContain("No events were recorded for this job.");
  });
});
