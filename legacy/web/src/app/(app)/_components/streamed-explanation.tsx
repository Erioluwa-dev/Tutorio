"use client";

import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { createEventParser } from "@/lib/teach-events";

type Phase = "writing" | "checking" | "error";

const NETWORK_ERROR = "Network error. Please try again.";

/**
 * Shows the Teacher's explanation as it is written, then swaps to the saved, validated text by reloading the
 * view. What streams here is display-only: it is retracted if the finished reply fails validation.
 * The visible text is not a live region (it would announce every token); a short status line is.
 */
export function StreamedExplanation({ sessionId }: { sessionId: string }) {
  const router = useRouter();
  const [text, setText] = useState("");
  const [phase, setPhase] = useState<Phase>("writing");
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    const abort = new AbortController();
    setText("");
    setError(null);
    setPhase("writing");

    async function run() {
      try {
        const res = await fetch(`/api/learn/${encodeURIComponent(sessionId)}/teach`, {
          method: "POST",
          signal: abort.signal,
          credentials: "same-origin",
        });
        if (!res.ok || res.body === null) {
          const body = (await res.json().catch(() => null)) as { error?: unknown } | null;
          setError(typeof body?.error === "string" ? body.error : NETWORK_ERROR);
          setPhase("error");
          return;
        }
        const parse = createEventParser();
        const decoder = new TextDecoder();
        const reader = res.body.getReader();
        let finished = false;
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          for (const event of parse(decoder.decode(value, { stream: true }))) {
            if (event.t === "text") {
              setText((prev) => prev + event.text);
            } else if (event.t === "discard") {
              setText("");
              setPhase("checking");
            } else if (event.t === "done") {
              finished = true;
              setPhase("checking");
              router.refresh();
            } else {
              finished = true;
              if (event.refresh) router.refresh();
              setError(event.message);
              setPhase("error");
            }
          }
        }
        if (!finished) {
          setError(NETWORK_ERROR);
          setPhase("error");
        }
      } catch {
        if (abort.signal.aborted) return;
        setError(NETWORK_ERROR);
        setPhase("error");
      }
    }
    void run();
    return () => {
      abort.abort();
    };
  }, [sessionId, attempt, router]);

  const busy = phase !== "error";
  return (
    <div className="streamed" aria-busy={busy}>
      <p className="muted" aria-live="polite">
        {phase === "writing" && "Writing your explanation..."}
        {phase === "checking" && "Checking the explanation..."}
        {phase === "error" && ""}
      </p>
      {text !== "" && <p className="prose">{text}</p>}
      {phase === "error" && error !== null && (
        <p>
          <span role="alert" className="error">
            {error}
          </span>{" "}
          <button
            type="button"
            className="secondary"
            onClick={() => {
              setAttempt((n) => n + 1);
            }}
          >
            Retry
          </button>
        </p>
      )}
    </div>
  );
}
