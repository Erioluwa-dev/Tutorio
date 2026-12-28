"use client";

import { useId, useState } from "react";
import { reportContentAction } from "@/app/actions";
import { ReportSheet } from "./report-sheet";

/** What is being reported. A tutor reply carries its own text, because replies are not stored. */
export type ReportTarget =
  | { kind: "teaching" | "feedback"; sessionId: string; conceptId: string }
  | { kind: "tutor"; sessionId: string; conceptId: string; reply: string }
  | { kind: "notes"; courseId: string; conceptId: string };

const REASONS = [
  { value: "incorrect", label: "Something here is wrong" },
  { value: "unclear", label: "It is confusing or hard to follow" },
  { value: "other", label: "Something else" },
] as const;

const MAX_NOTE = 500;
const MAX_PART = 300;

/**
 * "Report a mistake" for text Tutorio wrote: a small form that goes to the people who review content (E-014).
 * It never changes grades, progress or what you see next, and the form says so. It opens in a sheet (V-003).
 * `label` shortens the trigger (a tutor reply says just "Report"); screen readers still hear what is reported.
 */
export function ReportMistake({ target, label }: { target: ReportTarget; label?: string }) {
  const id = useId();
  const [reason, setReason] = useState<string>("");
  const [part, setPart] = useState("");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [sent, setSent] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(e: React.SyntheticEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const where = target.kind === "notes" ? { courseId: target.courseId } : { sessionId: target.sessionId };
      const result = await reportContentAction({
        kind: target.kind,
        ...where,
        conceptId: target.conceptId,
        reason,
        note,
        excerpt: target.kind === "tutor" ? target.reply : part,
      });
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
      className="report-mistake"
      trigger={label ?? "Report a mistake"}
      {...(label !== undefined && { triggerDetail: target.kind === "tutor" ? "a mistake in this reply" : "a mistake" })}
      title="Report a mistake"
      intro="A reviewer reads every report."
      sent={sent}
      sentNote="Thanks. We will take a look. Your progress is not affected."
    >
      {(close) => (
        <form onSubmit={(e) => void submit(e)} aria-describedby={`${id}-help`}>
          <fieldset role="radiogroup" aria-labelledby={`${id}-legend`}>
            <legend id={`${id}-legend`}>What is the problem?</legend>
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
          {target.kind !== "tutor" && (
            <div className="field">
              <label htmlFor={`${id}-part`}>Which part? (optional)</label>
              <input
                id={`${id}-part`}
                value={part}
                maxLength={MAX_PART}
                onChange={(e) => {
                  setPart(e.target.value);
                }}
              />
            </div>
          )}
          <div className="field">
            <label htmlFor={`${id}-note`}>Tell us more (optional)</label>
            <textarea
              id={`${id}-note`}
              value={note}
              maxLength={MAX_NOTE}
              rows={3}
              onChange={(e) => {
                setNote(e.target.value);
              }}
            />
            <p id={`${id}-help`} className="help">
              {note.length} of {MAX_NOTE} characters.
              {target.kind === "tutor" ? " We will receive this reply and your message." : ""} Reports are read by our team only, and do not change your
              grade or progress.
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
