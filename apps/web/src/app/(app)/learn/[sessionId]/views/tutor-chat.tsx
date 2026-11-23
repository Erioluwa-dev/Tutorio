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

/** Ready-made questions. They are sent like a typed message, through the same guarded tutor; none of them asks for the answer. */
export const TUTOR_SUGGESTIONS = ["Explain it more simply", "Where do I start?", "What should I check?"] as const;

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

  async function send(text: string, fromDraft: boolean) {
    const message = text.trim();
    if (message === "" || busy) return;
    setBusy(true);
    setError(null);
    try {
      const result = await askTutorAction(sessionId, message, turns);
      if (result.ok) {
        setTurns((prev) => [...prev, { from: "student", text: message }, { from: "tutor", text: result.value.reply }]);
        if (fromDraft) setDraft("");
      } else {
        setError(result.message);
      }
    } catch {
      setError("Network error. Please try again.");
    } finally {
      setBusy(false);
    }
  }

  function onSubmit(e: SubmitEvent<HTMLFormElement>) {
    e.preventDefault();
    void send(draft, true);
  }

  if (!open) {
    return (
      <button
        type="button"
        className="btn btn-secondary btn-block tutor-open"
        onClick={() => {
          setOpen(true);
        }}
      >
        Ask the tutor
      </button>
    );
  }

  return (
    <section aria-labelledby="tutor-heading" className="tutor">
      <div className="tutor-head">
        <div>
          <h2 id="tutor-heading">Ask the tutor</h2>
          <p className="help">About {conceptName} · hints, not answers</p>
        </div>
        <button
          type="button"
          className="btn btn-quiet btn-sm"
          onClick={() => {
            setOpen(false);
          }}
        >
          Close<span className="sr-only"> the tutor</span>
        </button>
      </div>
      <p className="help tutor-explain">
        Stuck on {conceptName}? The tutor helps you think it through with questions. It won&apos;t give you the
        answer; use a hint for that.
      </p>
      <ol className="plain tutor-log" aria-live="polite">
        {turns.length === 0 && <li className="tutor-empty muted">Ask about anything on this screen.</li>}
        {turns.map((t, i) =>
          t.from === "student" ? (
            <li key={i} className="tutor-turn tutor-student">
              <span className="sr-only">You: </span>
              <div className="bubble">
                <span className="prose">{t.text}</span>
              </div>
            </li>
          ) : (
            <li key={i} className="tutor-turn tutor-reply">
              <span className="sr-only">Tutor: </span>
              <div className="bubble">
                <RichText text={t.text} />
              </div>
              <AiNotice reportLabel="Report" report={{ kind: "tutor", sessionId, conceptId, reply: t.text }} />
            </li>
          ),
        )}
        {busy && <li className="tutor-thinking muted">The tutor is thinking…</li>}
      </ol>
      <ul className="tutor-suggestions" aria-label="Suggested questions">
        {TUTOR_SUGGESTIONS.map((s) => (
          <li key={s}>
            <button type="button" className="btn btn-secondary btn-sm" disabled={busy} onClick={() => void send(s, false)}>
              {s}
            </button>
          </li>
        ))}
      </ul>
      <form className="tutor-composer" onSubmit={onSubmit}>
        <label htmlFor="tutor-message" className="sr-only">
          Ask about {conceptName}
        </label>
        <textarea
          id="tutor-message"
          rows={2}
          maxLength={MAX_CHARS}
          placeholder={`Ask about ${conceptName}`}
          value={draft}
          onChange={(e) => {
            setDraft(e.target.value);
          }}
          disabled={busy}
        />
        <button type="submit" className="icon-btn tutor-send" aria-label={busy ? "Sending" : "Send"} disabled={busy || draft.trim() === ""}>
          <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <path d="M5 12h14" />
            <path d="m13 6 6 6-6 6" />
          </svg>
        </button>
      </form>
      {error && (
        <p role="alert" className="error">
          {error}
        </p>
      )}
    </section>
  );
}
