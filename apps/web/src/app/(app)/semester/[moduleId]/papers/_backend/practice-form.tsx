"use client";

import { useState } from "react";
import type { PracticeResult } from "@tutorio/learning";
import { KeyStatusBadge } from "../../../../_backend/key-status-badge";
import { explainAction, submitPracticeAction } from "../actions";

const OUTCOME_TEXT: Record<PracticeResult["outcome"], string> = {
  correct: "Correct",
  partially_correct: "Partly correct",
  incorrect: "Not quite",
  insufficient_evidence: "Saved, not marked",
};

/** The answer form of one past question, then the result with its status label and "Explain". */
export function PracticeForm({
  questionId,
  options,
  multiline,
  attempted,
}: {
  questionId: string;
  options: { id: string; text: string }[] | null;
  multiline: boolean;
  attempted: boolean;
}) {
  const [response, setResponse] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [result, setResult] = useState<PracticeResult | null>(null);
  const [explanation, setExplanation] = useState<{ explanation: string; caveat: string | null } | null>(null);

  async function submit(): Promise<void> {
    setBusy(true);
    setMessage(null);
    setExplanation(null);
    try {
      const r = await submitPracticeAction(questionId, response);
      if (r.ok) setResult(r.value);
      else setMessage(r.message);
    } catch {
      setMessage("Network error. Please try again.");
    } finally {
      setBusy(false);
    }
  }

  async function explain(): Promise<void> {
    setBusy(true);
    setMessage(null);
    try {
      const r = await explainAction(questionId);
      if (r.ok) setExplanation(r.value);
      else setMessage(r.message);
    } catch {
      setMessage("Network error. Please try again.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div>
      {options !== null ? (
        <fieldset disabled={busy}>
          <legend>Your answer</legend>
          {options.map((o) => (
            <label key={o.id} style={{ display: "block" }}>
              <input type="radio" name="answer" value={o.id} checked={response === o.id} onChange={() => { setResponse(o.id); }} /> {o.id}) {o.text}
            </label>
          ))}
        </fieldset>
      ) : (
        <label>
          Your answer
          {multiline ? <textarea rows={6} value={response} onChange={(e) => { setResponse(e.target.value); }} disabled={busy} /> : <input value={response} onChange={(e) => { setResponse(e.target.value); }} disabled={busy} />}
        </label>
      )}
      <button type="button" className="btn btn-primary" disabled={busy || response.trim() === ""} onClick={() => void submit()}>
        {busy ? "Checking..." : "Check my answer"}
      </button>
      {message !== null && (
        <p role="alert" className="error">
          {message}
        </p>
      )}
      {result !== null && (
        <div role="status" data-testid="practice-result">
          <h2>{OUTCOME_TEXT[result.outcome]}</h2>
          <p>
            <KeyStatusBadge status={result.keyStatus} />
          </p>
          {result.notices.map((n) => (
            <p key={n} className="ai-notice">
              {n}
            </p>
          ))}
          {result.right !== null && <p>{result.right}</p>}
          {result.wrong !== null && <p>{result.wrong}</p>}
          {result.correctAnswer !== null && <p>Answer: {result.correctAnswer}</p>}
          {!result.countsTowardProgress && <p className="muted">This answer doesn&apos;t count toward your progress.</p>}
        </div>
      )}
      {(result !== null || attempted) && (
        <div>
          <button type="button" className="btn btn-secondary" disabled={busy} onClick={() => void explain()}>
            Explain
          </button>
          {explanation !== null && (
            <div data-testid="explanation">
              <p style={{ whiteSpace: "pre-wrap" }}>{explanation.explanation}</p>
              {explanation.caveat !== null && <p className="ai-notice">{explanation.caveat}</p>}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
