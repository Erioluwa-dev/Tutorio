import { getJobOwner, listJobEvents } from "@tutorio/db";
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
      list: (userId, jobId, afterSeq) => listJobEvents(db, userId, jobId, afterSeq),
      sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
      clock: () => Date.now() - startedAt,
      pollMs: POLL_MS,
      maxMs: STREAM_MS,
    },
    id,
    request.headers.get("last-event-id"),
    request.signal,
  );
}
