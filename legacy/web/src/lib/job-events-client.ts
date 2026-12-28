"use client";

import { useEffect, useState } from "react";
import { z } from "zod";
import { applyFrame, emptyRun, type EndFrame, type Frame, type RunView, type WireRunEvent } from "./run-steps";

/** The part of the browser's EventSource this client uses, so tests can stand in for it. */
export interface EventSourceLike {
  readyState: number;
  onerror: ((event: Event) => void) | null;
  addEventListener(type: string, listener: (event: { data: string }) => void): void;
  close(): void;
}

/** `EventSource.CLOSED`: the browser has given up (a refused stream) and will not retry. */
const CLOSED = 2;

const count = z.number().int().min(0);
const rowSchema = z.object({
  seq: z.number().int().positive(),
  runId: z.string(),
  parentId: z.string().nullable(),
  kind: z.enum(["stage", "step", "tool"]),
  stage: z.string(),
  state: z.enum(["pending", "running", "succeeded", "failed", "paused"]),
  counts: z.object({ done: count, total: count, passed: count.optional(), failed: count.optional() }),
  startedAt: z.string(),
  finishedAt: z.string().nullable(),
});
const endSchema = z.object({ status: z.string(), limited: z.object({ shortfall: count, nextAvailableAt: z.string().nullable() }).optional() });

function parse<T>(schema: z.ZodType<T>, raw: string): T | null {
  try {
    const result = schema.safeParse(JSON.parse(raw));
    return result.success ? result.data : null;
  } catch {
    // A frame that is not JSON is dropped; the stream carries on with the next one.
    return null;
  }
}

export interface ConnectOptions {
  url: string;
  create: (url: string) => EventSourceLike;
  onFrame: (frame: Frame) => void;
  /** Called once when the stream is refused for good (not signed in, not the owner, no such job). */
  onFailure: (message: string) => void;
}

/**
 * Follows one job's events (A-001). The browser's own EventSource reconnects after a drop or after the server's
 * `timeout` frame and sends Last-Event-ID, so the stream resumes after the last row seen; this only has to stay open until the
 * `end` frame, and give up cleanly if the stream is refused. Returns the cleanup that closes it.
 */
export function connectJobEvents({ url, create, onFrame, onFailure }: ConnectOptions): () => void {
  const source = create(url);
  let stopped = false;
  const emit = (frame: Frame) => {
    if (!stopped) onFrame(frame);
  };
  const stop = () => {
    stopped = true;
    source.close();
  };
  source.addEventListener("run", (e) => {
    const row: WireRunEvent | null = parse(rowSchema, e.data);
    if (row !== null) emit({ type: "run", row });
  });
  source.addEventListener("end", (e) => {
    const data: EndFrame | null = parse(endSchema, e.data);
    emit({ type: "end", data: data ?? { status: "gone" } });
    // The job is over: closing stops the browser from reconnecting to a finished stream.
    stop();
  });
  source.onerror = () => {
    if (stopped || source.readyState !== CLOSED) return;
    stop();
    onFailure("We lost track of the progress. Your course is still being built.");
  };
  return stop;
}

/** The live view of a job's steps for a student. Cleans up its EventSource when the component unmounts. Key the caller by job id: a new job needs a new view. */
export function useJobRun(jobId: string): { run: RunView; failure: string | null } {
  const [run, setRun] = useState<RunView>(emptyRun);
  const [failure, setFailure] = useState<string | null>(null);
  useEffect(() => {
    return connectJobEvents({
      url: `/api/jobs/${encodeURIComponent(jobId)}/events`,
      create: (url) => new EventSource(url),
      onFrame: (frame) => {
        setRun((prev) => applyFrame(prev, frame));
      },
      onFailure: setFailure,
    });
  }, [jobId]);
  return { run, failure };
}
