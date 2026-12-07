"use client";

import { RawTrace, type TraceRow } from "@tutorio/agent-ui/trace";
import Link from "next/link";
import "@tutorio/agent-ui/styles.css";

/** A job's raw agent trace for admins: every step as the agent chat shows it. The page checks the role before it renders this. */
export function TraceView({ jobId, rows }: { jobId: string; rows: TraceRow[] }) {
  return (
    <section aria-labelledby="trace-heading" className="admin-trace">
      <Link className="btn btn-quiet btn-sm" href="/admin">
        Back to the queue
      </Link>
      <h1 id="trace-heading">Job trace</h1>
      <p className="help">
        Admin only. Raw step codes, states and counts for job <code>{jobId}</code>. Students see plain-language steps instead.
      </p>
      {rows.length === 0 ? <p>No events were recorded for this job.</p> : <RawTrace rows={rows} />}
    </section>
  );
}
