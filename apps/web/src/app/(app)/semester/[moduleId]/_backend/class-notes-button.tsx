"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { waitForModuleJob } from "@/lib/module-job-poll";
import { requestDropNotesAction } from "../drops/[dropId]/actions";
import { jobStatusAction } from "./actions";

const pollDelay = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 2500));

export type ClassNotesPhase = "idle" | "working" | "ready" | "failed";

/** What the button area shows. Pure so the four states can be checked without a browser. */
export function ClassNotesView({ phase, analysed, hasNotes, stale, message, viewHref, onMake }: { phase: ClassNotesPhase; analysed: boolean; hasNotes: boolean; stale: boolean; message: string | null; viewHref: string; onMake: () => void }) {
  const working = phase === "working";
  const showView = hasNotes && !working;
  const make = hasNotes ? (stale ? "Your class changed — make notes again" : "Make notes again") : "Make class notes";
  return (
    <div className="class-notes">
      {showView && <Link className="btn btn-primary" href={viewHref}>View class notes</Link>}
      {(!hasNotes || stale) && (
        <button type="button" className={showView ? "btn btn-secondary" : "btn btn-primary"} onClick={onMake} disabled={!analysed || working}>
          {working ? "Making class notes..." : make}
        </button>
      )}
      {!analysed && <p className="muted">Class notes unlock once this class has been analysed.</p>}
      {working && (
        <p role="status" className="muted">
          This takes a minute or two. You can leave this page; the notes will be here when you come back.
        </p>
      )}
      {phase === "ready" && !working && <p role="status" className="muted">Your class notes are ready.</p>}
      {message !== null && (
        <p role="alert" className="error">
          {message}
        </p>
      )}
    </div>
  );
}

/** "Make class notes": asks for the notes job, watches it, and refreshes the page when it is done. */
export function ClassNotesButton({ moduleId, dropId, analysed, hasNotes, stale }: { moduleId: string; dropId: string; analysed: boolean; hasNotes: boolean; stale: boolean }) {
  const router = useRouter();
  const left = useRef(false);
  const [phase, setPhase] = useState<ClassNotesPhase>("idle");
  const [message, setMessage] = useState<string | null>(null);

  useEffect(() => {
    left.current = false;
    return () => {
      left.current = true;
    };
  }, []);

  async function onMake(): Promise<void> {
    setMessage(null);
    setPhase("working");
    try {
      const r = await requestDropNotesAction(moduleId, dropId);
      if (!r.ok) {
        setMessage(r.message);
        setPhase("failed");
        return;
      }
      const outcome = await waitForModuleJob(() => jobStatusAction(r.jobId), () => left.current, pollDelay);
      if (outcome === "left") return;
      if (outcome === "succeeded") setPhase("ready");
      else {
        setPhase("failed");
        setMessage(outcome === "unavailable" ? "We couldn't check the class notes. Please try again." : "We couldn't make the class notes this time. Please try again.");
      }
      router.refresh();
    } catch {
      setMessage("Network error. Please try again.");
      setPhase("failed");
    }
  }

  return <ClassNotesView phase={phase} analysed={analysed} hasNotes={hasNotes} stale={stale} message={message} viewHref={`/semester/${moduleId}/drops/${dropId}/notes`} onMake={() => void onMake()} />;
}
