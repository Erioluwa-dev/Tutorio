"use client";

import { useId, useState } from "react";
import { reportQuestionAction } from "@/app/actions";
import { ReportSheet } from "../../../_components/report-sheet";

const REASONS = [
  { value: "wrong_answer", label: "The answer key looks wrong" },
  { value: "unclear", label: "The question is confusing or ambiguous" },
  { value: "typo", label: "There is a mistake in the wording or formatting" },
  { value: "other", label: "Something else" },
] as const;

const MAX_NOTE = 500;

/**
 * A report goes to the people who review questions (Q-003). It never changes your grade or what you see next,
 * so the form says so, and it is the same on every question screen. It opens in a sheet (V-003).
 */
export function ReportQuestion({ sessionId, questionId }: { sessionId: string; questionId: string }) {
  const id = useId();
  const [reason, setReason] = useState<string>("");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [sent, setSent] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(e: React.SyntheticEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const result = await reportQuestionAction(sessionId, questionId, reason, note);
      if (result.ok) setSent(true);
      else setError(result.message);
    } catch {
      setError("Network error. Please try again.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <ReportSheet
      className="inline-report"
      trigger="Report a problem with this question"
      title="Report a problem with this question"
      intro="A reviewer reads every report."
      sent={sent}
      sentNote="Thanks. We will check this question. Your answer and progress are not affected."
    >
      {(close) => (
        <form onSubmit={(e) => void submit(e)} aria-describedby={`${id}-note`}>
          <fieldset role="radiogroup" aria-labelledby={`${id}-legend`}>
            <legend id={`${id}-legend`}>What is wrong?</legend>
            {REASONS.map((r) => (
              <label key={r.value} className="choice">
                <input
                  type="radio"
                  name={`${id}-reason`}
                  value={r.value}
                  required
                  checked={reason === r.value}
                  onChange={() => {
                    setReason(r.value);
                  }}
                />
                {r.label}
              </label>
            ))}
          </fieldset>
          <div className="field">
            <label htmlFor={`${id}-text`}>Tell us more (optional)</label>
            <textarea
              id={`${id}-text`}
              value={note}
              maxLength={MAX_NOTE}
              rows={3}
              onChange={(e) => {
                setNote(e.target.value);
              }}
            />
            <p id={`${id}-note`} className="help">
              {note.length} of {MAX_NOTE} characters. Reports are read by our team only, and do not change your grade or progress.
            </p>
          </div>
          {error !== null && (
            <p role="alert" className="error">
              {error}
            </p>
          )}
          <div className="report-sheet-actions">
            <button type="button" className="btn btn-secondary" onClick={close}>
              Cancel
            </button>
            <button type="submit" className="btn btn-primary" disabled={busy || reason === ""}>
              {busy ? "Sending..." : "Send report"}
            </button>
          </div>
        </form>
      )}
    </ReportSheet>
  );
}
