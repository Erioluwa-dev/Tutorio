import { getJobOwner, getUserJob, listJobEvents } from "@tutorio/db";
import { limitedFor } from "@tutorio/learning";
import { headers } from "next/headers";
import { jobEventsFlow } from "@/lib/job-events-stream";
import { getAuth, getDb } from "@/lib/server";

export const dynamic = "force-dynamic";
// The stream closes itself a little before this and the browser reconnects with Last-Event-ID.
export const maxDuration = 300;

const POLL_MS = 1000;
const STREAM_MS = 240_000;

/** Server-sent events for one job's progress, for its owner only (D-39). */
export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }): Promise<Response> {
  const { id } = await params;
  const db = getDb();
  const startedAt = Date.now();
  return jobEventsFlow(
    {
      getSession: async () => getAuth().api.getSession({ headers: await headers() }),
      getOwner: (jobId) => getJobOwner(db, jobId),
      limited: async (userId, jobId) => {
        const row = await getUserJob(db, userId, jobId);
        if (row === null) return null;
        const result = await limitedFor(db, userId, row.kind, new Date());
        return result.ok ? null : { shortfall: result.shortfall, nextAvailableAt: result.nextAvailableAt?.toISOString() ?? null };
      },
      list: (userId, jobId, afterSeq) => listJobEvents(db, userId, jobId, afterSeq),
      // Wakes on abort, so a closed connection does not wait out the interval or poll once more.
      sleep: (ms) =>
        new Promise<void>((resolve) => {
          const done = () => {
            clearTimeout(timer);
            request.signal.removeEventListener("abort", done);
            resolve();
          };
          const timer = setTimeout(done, ms);
          request.signal.addEventListener("abort", done, { once: true });
          if (request.signal.aborted) done();
        }),
      clock: () => Date.now() - startedAt,
      pollMs: POLL_MS,
      maxMs: STREAM_MS,
    },
    id,
    request.headers.get("last-event-id"),
    request.signal,
  );
}
