import type { StoredJobEvent } from "@tutorio/db";
import type { SessionLike } from "./learning-actions";

const SSE = { "content-type": "text/event-stream; charset=utf-8", "cache-control": "no-store, no-transform", "x-content-type-options": "nosniff" };

/** Job states after which no new events can arrive. */
const TERMINAL = new Set(["succeeded", "failed", "cancelled"]);

export interface JobEventsDeps {
  getSession: () => Promise<SessionLike | null>;
  getOwner: (jobId: string) => Promise<{ userId: string | null; status: string } | null>;
  list: (userId: string, jobId: string, afterSeq: number) => Promise<StoredJobEvent[]>;
  sleep: (ms: number) => Promise<void>;
  /** Milliseconds since the stream began; injected so tests control time. */
  clock: () => number;
  pollMs: number;
  /** After this long the stream closes with `timeout` and the browser reconnects with Last-Event-ID. */
  maxMs: number;
}

function problem(status: number, message: string): Response {
  return Response.json({ error: message }, { status, headers: { "cache-control": "no-store" } });
}

const frame = (event: string, data: unknown, id?: number): string => `${id === undefined ? "" : `id: ${String(id)}\n`}event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;

/**
 * Owner-only SSE for one job's events (D-39). The user id comes only from the session; a job that is not theirs is
 * refused before any event is read. Sends the rows that exist, follows new ones, and ends once the job is terminal and
 * every row has been sent.
 */
export async function jobEventsFlow(deps: JobEventsDeps, jobId: string, lastEventId: string | null, signal: AbortSignal): Promise<Response> {
  const session = await deps.getSession();
  if (session === null) return problem(401, "Sign in to follow this.");
  const userId = session.user.id;
  const owner = await deps.getOwner(jobId);
  if (owner === null) return problem(404, "Not found.");
  // A job with no owner is never a student's to watch.
  if (owner.userId !== userId) return problem(403, "Not yours.");

  const resumeFrom = Number(lastEventId);
  let cursor = Number.isInteger(resumeFrom) && resumeFrom > 0 ? resumeFrom : 0;
  const encoder = new TextEncoder();

  const body = new ReadableStream<Uint8Array>({
    async start(controller) {
      const send = (text: string) => {
        controller.enqueue(encoder.encode(text));
      };
      try {
        while (!signal.aborted) {
          // Status first, rows second: a row written between the two is still sent before a terminal status ends the stream.
          const now = await deps.getOwner(jobId);
          const rows = await deps.list(userId, jobId, cursor);
          for (const row of rows) {
            send(frame("run", row, row.seq));
            cursor = row.seq;
          }
          const terminal = now === null || TERMINAL.has(now.status);
          if (terminal && rows.length === 0) {
            send(frame("end", { status: now?.status ?? "gone" }));
            break;
          }
          // A finished job may hold more rows than one read returns: read again at once, no waiting.
          if (terminal) continue;
          if (deps.clock() >= deps.maxMs) {
            send(frame("timeout", {}));
            break;
          }
          await deps.sleep(deps.pollMs);
        }
      } catch {
        // Never forward internals; the client reconnects and resumes from the last id it saw.
        send(frame("error", { message: "Something went wrong." }));
      } finally {
        controller.close();
      }
    },
  });
  return new Response(body, { headers: SSE });
}
