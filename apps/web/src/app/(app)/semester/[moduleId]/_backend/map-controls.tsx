"use client";

import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { GeneratingScreen } from "../../../_components/generating-screen";
import { jobStatusAction, requestMapAction, startStudyAction } from "./actions";

const POLL_MS = 2500;
const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/** Waits for a job to finish. Resolves with its final status, or null when the page was left or the status cannot be read. */
async function waitForJob(jobId: string, cancelled: () => boolean): Promise<"succeeded" | "failed" | null> {
  for (;;) {
    await sleep(POLL_MS);
    if (cancelled()) return null;
    try {
      const r = await jobStatusAction(jobId);
      if (!r.ok) return null;
      if (r.value.status === "succeeded") return "succeeded";
      if (r.value.status === "failed" || r.value.status === "cancelled") return "failed";
    } catch {
      return null;
    }
  }
}

function useLeaveFlag(): () => boolean {
  const left = useRef(false);
  useEffect(() => {
    left.current = false;
    return () => {
      left.current = true;
    };
  }, []);
  return () => left.current;
}

/** "Build the course map": asks for the build, then watches the job and refreshes the page when it is done. */
export function BuildMapButton({ moduleId, resumeJobId, label }: { moduleId: string; resumeJobId: string | null; label: string }) {
  const router = useRouter();
  const cancelled = useLeaveFlag();
  const [busy, setBusy] = useState(resumeJobId !== null);
  const [message, setMessage] = useState<string | null>(null);
  const watching = useRef<string | null>(null);

  async function watch(jobId: string): Promise<void> {
    if (watching.current === jobId) return;
    watching.current = jobId;
    setBusy(true);
    const outcome = await waitForJob(jobId, cancelled);
    watching.current = null;
    if (outcome === "failed") setMessage("We couldn't build the course map this time. You can try again in an hour.");
    if (outcome !== null) {
      setBusy(false);
      router.refresh();
    }
  }

  useEffect(() => {
    if (resumeJobId !== null) void watch(resumeJobId);
  }, [resumeJobId]);

  async function onClick(): Promise<void> {
    setMessage(null);
    setBusy(true);
    try {
      const r = await requestMapAction(moduleId);
      if (!r.ok) {
        setMessage(r.message);
        setBusy(false);
      } else if ("jobId" in r.value) await watch(r.value.jobId);
      else {
        setBusy(false);
        router.refresh();
      }
    } catch {
      setMessage("Network error. Please try again.");
      setBusy(false);
    }
  }

  return (
    <div>
      <button type="button" className="btn btn-primary" onClick={() => void onClick()} disabled={busy}>
        {busy ? "Building the course map..." : label}
      </button>
      {busy && (
        <p role="status" className="muted">
          This takes a minute or two. You can leave this page; the map will be here when you come back.
        </p>
      )}
      {message !== null && (
        <p role="alert" className="error">
          {message}
        </p>
      )}
    </div>
  );
}

/** "Study": starts a session; when the concept needs its questions written first, shows the generating screen until they are ready. */
export function StudyButton({ moduleId, conceptId, title, label, secondary = false, sourceSessionId }: { moduleId: string; conceptId: string | null; title: string; label: string; secondary?: boolean; sourceSessionId?: string }) {
  const router = useRouter();
  const cancelled = useLeaveFlag();
  const [busy, setBusy] = useState(false);
  const [preparing, setPreparing] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  async function start(round = 1): Promise<void> {
    const r = await startStudyAction(moduleId, conceptId, sourceSessionId);
    if (!r.ok) {
      setMessage(r.message);
      setBusy(false);
      setPreparing(false);
      return;
    }
    if ("sessionId" in r.value) {
      router.push(`/learn/${r.value.sessionId}`);
      return;
    }
    setPreparing(true);
    const outcome = await waitForJob(r.value.preparingJobId, cancelled);
    if (outcome === null) return;
    // Succeeded: the session can start now. Failed: asking again says why, or tries once more when it is allowed.
    if (round >= 3) {
      setMessage("We couldn't prepare this concept right now. Please try again later.");
      setBusy(false);
      setPreparing(false);
      return;
    }
    await start(round + 1);
  }

  async function onClick(): Promise<void> {
    setMessage(null);
    setBusy(true);
    try {
      await start();
    } catch {
      setMessage("Network error. Please try again.");
      setBusy(false);
      setPreparing(false);
    }
  }

  return (
    <>
      {preparing && <GeneratingScreen topic={title} authored={false} />}
      <button type="button" className={secondary ? "btn btn-secondary btn-sm" : "btn btn-primary"} onClick={() => void onClick()} disabled={busy}>
        {busy ? "Starting..." : label}
      </button>
      {message !== null && (
        <p role="alert" className="error">
          {message}
        </p>
      )}
    </>
  );
}
