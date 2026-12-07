import { headers } from "next/headers";
import { notFound, redirect } from "next/navigation";
import { listJobEventsForReview } from "@tutorio/db";
import { getAuth, getDb } from "@/lib/server";
import "../../admin.css";
import { traceFlow } from "./trace-flow";
import { TraceView } from "./trace-view";

export const dynamic = "force-dynamic";

/** A job's raw trace. A student gets the same not-found as for any page that does not exist, and nothing is read for them. */
export default async function JobTracePage({ params }: { params: Promise<{ jobId: string }> }) {
  const { jobId } = await params;
  const session = await getAuth().api.getSession({ headers: await headers() });
  const result = await traceFlow({
    session,
    env: process.env,
    jobId,
    load: async (id) =>
      (await listJobEventsForReview(getDb(), id)).map((e) => ({ ...e, startedAt: e.startedAt.toISOString(), finishedAt: e.finishedAt === null ? null : e.finishedAt.toISOString() })),
  });
  if (result.kind === "sign-in") redirect("/sign-in");
  if (result.kind === "not-found") notFound();
  return <TraceView jobId={jobId} rows={result.rows} />;
}
