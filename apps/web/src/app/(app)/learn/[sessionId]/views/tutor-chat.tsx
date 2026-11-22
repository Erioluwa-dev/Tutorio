"use client";

import { useState, type SubmitEvent } from "react";
import { askTutorAction } from "@/app/actions";
import { AiNotice } from "../../../_components/ai-notice";
import { RichText } from "../../../_components/rich-text";

interface Turn {
  from: "student" | "tutor";
  text: string;
}

const MAX_CHARS = 1000;

/**
 * "Ask the tutor": a Socratic helper tied to the current step. It answers with guiding questions, never the
 * answer. The conversation lives only in this component; reloading the page starts a new one.
 */
export function TutorChat({ sessionId, conceptId, conceptName }: { sessionId: string; conceptId: string; conceptName: string }) {
  const [open, setOpen] = useState(false);
  const [turns, setTurns] = useState<Turn[]>([]);
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function onSubmit(e: SubmitEvent<HTMLFormElement>) {
    e.preventDefault();
    const message = draft.trim();
    if (message === "" || busy) return;
    setBusy(true);
    setError(null);
    try {
      const result = await askTutorAction(sessionId, message, turns);
      if (result.ok) {
        setTurns((prev) => [...prev, { from: "student", text: message }, { from: "tutor", text: result.value.reply }]);
        setDraft("");
      } else {
        setError(result.message);
      }
    } catch {
      setError("Network error. Please try again.");
    } finally {
      setBusy(false);
    }
  }

  if (!open) {
    return (
      <p>
        <button type="button" className="secondary" onClick={() => {
            setOpen(true);
          }}>
          Ask the tutor
        </button>
      </p>
    );
  }

  return (
    <section aria-labelledby="tutor-heading" className="tutor">
      <h2 id="tutor-heading">Ask the tutor</h2>
      <p className="help">
        Stuck on {conceptName}? The tutor helps you think it through with questions. It won&apos;t give you the
        answer; use a hint for that.
      </p>
      <ol className="plain tutor-log" aria-live="polite">
        {turns.length === 0 && <li className="muted">Ask about anything on this screen.</li>}
        {turns.map((t, i) => (
          <li key={i} className={t.from === "student" ? "tutor-student" : "tutor-reply"}>
            <strong>{t.from === "student" ? "You" : "Tutor"}:</strong>{" "}
            {t.from === "tutor" ? <RichText text={t.text} /> : <span className="prose">{t.text}</span>}
            {t.from === "tutor" && <AiNotice report={{ kind: "tutor", sessionId, conceptId, reply: t.text }} />}
          </li>
        ))}
        {busy && <li className="muted">The tutor is thinking…</li>}
      </ol>
      <form onSubmit={(e) => void onSubmit(e)}>
        <div className="field">
          <label htmlFor="tutor-message">Your message</label>
          <textarea
            id="tutor-message"
            rows={3}
            maxLength={MAX_CHARS}
            value={draft}
            onChange={(e) => {
              setDraft(e.target.value);
            }}
            disabled={busy}
          />
        </div>
        {error && (
          <p role="alert" className="error">
            {error}
          </p>
        )}
        <div className="links">
          <button type="submit" disabled={busy || draft.trim() === ""}>
            {busy ? "Sending…" : "Send"}
          </button>
          <button type="button" className="secondary" onClick={() => {
              setOpen(false);
            }}>
            Close
          </button>
        </div>
      </form>
    </section>
  );
}
