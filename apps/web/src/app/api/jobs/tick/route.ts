import { handleTick } from "@/lib/job-tick";
import { getJobRunner } from "@/lib/server";

export const dynamic = "force-dynamic";
// A tick starts jobs for up to 50 seconds; the last one may run past that.
export const maxDuration = 120;

/** Hit every minute by the platform's cron with the `x-jobs-secret` header (D-19). */
export async function POST(request: Request): Promise<Response> {
  return handleTick(request, process.env["JOBS_SECRET"], getJobRunner);
}
