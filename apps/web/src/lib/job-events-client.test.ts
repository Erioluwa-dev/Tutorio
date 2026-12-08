import { describe, expect, test } from "bun:test";
import { connectJobEvents, type EventSourceLike } from "./job-events-client";
import type { Frame, WireRunEvent } from "./run-steps";

type Listener = (e: { data: string; lastEventId?: string }) => void;

class FakeSource implements EventSourceLike {
  readyState = 1;
  closed = 0;
  onerror: ((event: Event) => void) | null = null;
  private listeners = new Map<string, Listener[]>();
  constructor(readonly url: string) {}
  addEventListener(type: string, listener: Listener): void {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), listener]);
  }
  close(): void {
    this.closed += 1;
    this.readyState = 2;
  }
  emit(type: string, data: unknown, id = ""): void {
    for (const l of this.listeners.get(type) ?? []) l({ data: JSON.stringify(data), lastEventId: id });
  }
}

const run = (seq: number): WireRunEvent => ({ seq, runId: `r${String(seq)}`, parentId: null, kind: "stage", stage: "recompute", state: "running", counts: { done: 0, total: 1 }, startedAt: "2026-01-01T00:00:00.000Z", finishedAt: null });

function setup() {
  const sources: FakeSource[] = [];
  const frames: Frame[] = [];
  const failures: string[] = [];
  const stop = connectJobEvents({
    url: "/api/jobs/job-1/events",
    create: (url) => {
      const s = new FakeSource(url);
      sources.push(s);
      return s;
    },
    onFrame: (f) => frames.push(f),
    onFailure: (m) => failures.push(m),
  });
  return { sources, frames, failures, stop };
}

describe("job events client", () => {
  test("opens the owner-only events URL once", () => {
    const { sources } = setup();
    expect(sources.map((s) => s.url)).toEqual(["/api/jobs/job-1/events"]);
  });

  test("turns run frames into rows", () => {
    const { sources, frames } = setup();
    sources[0]?.emit("run", run(1), "1");
    expect(frames).toEqual([{ type: "run", row: run(1) }]);
  });

  test("the end frame closes the stream so the browser does not reconnect", () => {
    const { sources, frames } = setup();
    sources[0]?.emit("end", { status: "succeeded" });
    expect(frames).toEqual([{ type: "end", data: { status: "succeeded" } }]);
    expect(sources[0]?.closed).toBe(1);
  });

  test("a timeout frame keeps the source open: the browser reconnects with Last-Event-ID by itself", () => {
    const { sources } = setup();
    sources[0]?.emit("timeout", {});
    expect(sources[0]?.closed).toBe(0);
  });

  test("a dropped connection the browser is retrying is not a failure", () => {
    const { sources, failures } = setup();
    if (sources[0] !== undefined) sources[0].readyState = 0;
    sources[0]?.onerror?.(new Event("error"));
    expect(failures).toEqual([]);
    expect(sources[0]?.closed).toBe(0);
  });

  test("a refused stream (the browser gave up) says so and closes", () => {
    const { sources, failures } = setup();
    if (sources[0] !== undefined) sources[0].readyState = 2;
    sources[0]?.onerror?.(new Event("error"));
    expect(failures).toHaveLength(1);
  });

  test("a malformed frame is ignored without stopping the stream", () => {
    const { sources, frames } = setup();
    sources[0]?.emit("run", "not a row");
    expect(frames).toEqual([]);
    sources[0]?.emit("run", run(2), "2");
    expect(frames).toHaveLength(1);
  });

  test("cleanup closes the source and stops further frames", () => {
    const { sources, frames, stop } = setup();
    stop();
    expect(sources[0]?.closed).toBe(1);
    sources[0]?.emit("run", run(3), "3");
    expect(frames).toEqual([]);
  });
});
