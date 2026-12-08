"use client";

import { StudentStep } from "@tutorio/agent-ui/tutorio";
import { useId, useRef, useState, type SubmitEvent } from "react";
import { askTutorAction } from "@/app/actions";
import { AiNotice } from "../../../_components/ai-notice";
import { RichText } from "../../../_components/rich-text";
import { openSheet, restoreFocus, sheetKey, type FocusTarget } from "../../../_components/sheet-focus";
import "../../../_components/report-sheet.css";
import "../../../_components/run-steps.css";

export interface Turn {
  from: "student" | "tutor";
  text: string;
}

const MAX_CHARS = 1000;

/** Ready-made questions. They are sent like a typed message, through the same guarded tutor; none of them asks for the answer. */
export const TUTOR_SUGGESTIONS = ["Explain it more simply", "Where do I start?", "What should I check?"] as const;

function TickIcon() {
  return (
    <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="m5 12 5 5 9-10" />
    </svg>
  );
}

/**
 * The conversation. Each answer carries at most one plain step row (running while it is on its way, done once it
 * arrives); the student never sees what the tutor did behind the scenes.
 */
export function TutorLog({ sessionId, conceptId, turns, busy }: { sessionId: string; conceptId: string; turns: Turn[]; busy: boolean }) {
  return (
    <ol className="plain tutor-log run-steps" aria-live="polite">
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
            <StudentStep icon={<TickIcon />} title="Worked out a hint" detail="Questions to guide you, not the answer" status="success" />
            <span className="sr-only">Tutor: </span>
            <div className="bubble">
              <RichText text={t.text} />
            </div>
            <AiNotice reportLabel="Report" report={{ kind: "tutor", sessionId, conceptId, reply: t.text }} />
          </li>
        ),
      )}
      {busy && (
        <li className="tutor-turn tutor-reply">
          <StudentStep icon={<TickIcon />} title="Thinking it through" detail="Looking at your question and this step" status="streaming" />
        </li>
      )}
    </ol>
  );
}

/**
 * "Ask the tutor" as a sheet (A-011): a bottom sheet on phones, a centred one on wide screens, like Report a mistake. A Socratic
 * helper tied to the current step; it answers with guiding questions, never the answer. Escape, Close or a tap on the backdrop
 * closes it and gives focus back to the button. The conversation lives only in this component; reloading starts a new one.
 */
export function TutorChat({ sessionId, conceptId, conceptName }: { sessionId: string; conceptId: string; conceptName: string }) {
  const id = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const opener = useRef<FocusTarget | null>(null);
  const [turns, setTurns] = useState<Turn[]>([]);
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  function show(): void {
    const el = dialog.current;
    if (el !== null) opener.current = openSheet(el, trigger.current);
  }

  function close(): void {
    dialog.current?.close();
  }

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

  return (
    <div className="tutor-root no-print">
      <button ref={trigger} type="button" className="btn btn-secondary btn-block tutor-open" aria-haspopup="dialog" onClick={show}>
        Ask the tutor
      </button>
      <dialog
        ref={dialog}
        className="report-sheet tutor-sheet"
        aria-labelledby={`${id}-title`}
        onClose={() => {
          restoreFocus(opener.current);
        }}
        onCancel={(e) => {
          e.preventDefault();
          close();
        }}
        onKeyDown={(e) => {
          if (dialog.current !== null && sheetKey(e.key, dialog.current)) e.preventDefault();
        }}
        onClick={(e) => {
          if (e.target === e.currentTarget) close();
        }}
      >
        <div className="report-sheet-body tutor">
          <span className="report-sheet-handle" aria-hidden="true" />
          <div className="tutor-head">
            <div>
              <h2 id={`${id}-title`}>Ask the tutor</h2>
              <p className="help">About {conceptName} · hints, not answers</p>
            </div>
            <button type="button" className="icon-btn" aria-label="Close" onClick={close}>
              <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
                <path d="M6 6l12 12" />
                <path d="M18 6 6 18" />
              </svg>
            </button>
          </div>
          <p className="help tutor-explain">
            Stuck on {conceptName}? The tutor helps you think it through with questions. It won&apos;t give you the answer; use a hint for that.
          </p>
          <TutorLog sessionId={sessionId} conceptId={conceptId} turns={turns} busy={busy} />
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
            <label htmlFor={`${id}-message`} className="sr-only">
              Ask about {conceptName}
            </label>
            <textarea
              id={`${id}-message`}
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
        </div>
      </dialog>
    </div>
  );
}
