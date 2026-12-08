import type { TraceRow } from "@tutorio/agent-ui/trace";
import { adminAccess } from "../../queue";

export type TraceResult = { kind: "sign-in" } | { kind: "not-found" } | { kind: "ok"; rows: TraceRow[] };

/** A job id is a 36-character UUID-shaped string or a short id of letters, digits, `_` and `-` (up to 64); anything else is refused before it reaches the database. */
const JOB_ID = /^[0-9a-f-]{36}$|^[A-Za-z0-9_-]{1,64}$/;

/**
 * Who may read a job's raw trace (D-39: the raw web trace is admin-only). The role is checked first, on the server; the
 * rows are not loaded for anyone else, so nothing reaches a student's browser to be hidden.
 */
export async function traceFlow(deps: {
  session: { user: { email: string } } | null;
  env: Record<string, string | undefined>;
  jobId: string;
  load: (jobId: string) => Promise<TraceRow[]>;
}): Promise<TraceResult> {
  const access = adminAccess(deps.session, deps.env);
  if (access === "sign-in") return { kind: "sign-in" };
  if (access === "not-found" || !JOB_ID.test(deps.jobId)) return { kind: "not-found" };
  return { kind: "ok", rows: await deps.load(deps.jobId) };
}
