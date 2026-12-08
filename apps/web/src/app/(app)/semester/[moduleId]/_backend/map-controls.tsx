"use client";

import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { waitForModuleJob } from "@/lib/module-job-poll";
import { GeneratingScreen } from "../../../_components/generating-screen";
import { JobRunSteps } from "../../../_components/run-steps";
import { jobStatusAction, requestMapAction, startOverlayAction, startStudyAction } from "./actions";

const pollDelay = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 2500));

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
    const outcome = await waitForModuleJob(() => jobStatusAction(jobId), cancelled, pollDelay);
    watching.current = null;
    if (outcome === "left") return;
    setBusy(false);
    if (outcome === "unavailable") setMessage("We couldn't check the course map. Please try again.");
    else {
      if (outcome === "failed") setMessage("We couldn't build the course map this time. You can try again in an hour.");
      if (outcome === "cancelled") setMessage("Course map preparation stopped. Please try again.");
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

/**
 * What shows while a concept is prepared, and after polling stops. The steps stay mounted once the wait ends so the stream's
 * end frame (for example the credits-limited wording) is still seen; only a new attempt clears them.
 */
export function PreparingView({ busy, preparing, title, message }: { busy: boolean; preparing: string | null; title: string; message: string | null }) {
  return (
    <>
      {preparing !== null && busy && <GeneratingScreen topic={title} authored={false} jobId={preparing} />}
      {preparing !== null && !busy && message !== null && <JobRunSteps key={preparing} jobId={preparing} />}
      {message !== null && (
        <p role="alert" className="error">
          {message}
        </p>
      )}
    </>
  );
}

/** Which job's steps stay on screen once a wait ends with a message: the same job only when its steps explain the message, otherwise none. */
export function preparingAfterStop(preparing: string | null, keepSteps: boolean): string | null {
  return keepSteps ? preparing : null;
}

/** "Study": starts a session; when the concept needs its questions written first, shows the generating screen until they are ready. */
export function StudyButton({ moduleId, conceptId, title, label, secondary = false, accent = false, sourceSessionId, overlay = false }: { moduleId: string; conceptId: string | null; title: string; label: string; secondary?: boolean; accent?: boolean; sourceSessionId?: string; overlay?: boolean }) {
  const router = useRouter();
  const cancelled = useLeaveFlag();
  const [busy, setBusy] = useState(false);
  const [preparing, setPreparing] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);

  /** Ends the wait with a message. The job's steps stay only where they explain it (`keepSteps`: the credit limit); any other message would sit beside an older job's steps and read as theirs. */
  function stop(reason: string, keepSteps = false): void {
    setPreparing((current) => preparingAfterStop(current, keepSteps));
    setMessage(reason);
    setBusy(false);
  }

  async function start(round = 1): Promise<void> {
    // An extra topic is the student's own, so it starts through its own action; everything after (waiting, redirect) is shared.
    const r = overlay && conceptId !== null ? await startOverlayAction(moduleId, conceptId) : await startStudyAction(moduleId, conceptId, sourceSessionId);
    if (!r.ok) {
      stop(r.message);
      return;
    }
    if ("sessionId" in r.value) {
      router.push(`/learn/${r.value.sessionId}`);
      return;
    }
    const jobId = r.value.preparingJobId;
    setPreparing(jobId);
    const outcome = await waitForModuleJob(() => jobStatusAction(jobId), cancelled, pollDelay);
    if (outcome === "left") return;
    if (outcome === "unavailable" || outcome === "cancelled") {
      stop(outcome === "unavailable" ? "We couldn't check preparation. Please try again." : "Preparation stopped. Please try again.");
      return;
    }
    // Succeeded: the session can start now. Failed: asking again says why, or tries once more when it is allowed.
    if (round >= 3) {
      stop("We couldn't prepare this concept right now. Please try again later.", true);
      return;
    }
    await start(round + 1);
  }

  async function onClick(): Promise<void> {
    setMessage(null);
    setPreparing(null);
    setBusy(true);
    try {
      await start();
    } catch {
      stop("Network error. Please try again.");
    }
  }

  return (
    <>
      <button type="button" className={accent ? "btn btn-accent" : secondary ? "btn btn-secondary btn-sm" : "btn btn-primary"} onClick={() => void onClick()} disabled={busy}>
        {busy ? "Starting..." : label}
      </button>
      <PreparingView busy={busy} preparing={preparing} title={title} message={message} />
    </>
  );
}
