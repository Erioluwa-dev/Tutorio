"use client";

import { useState } from "react";
import { decideContentReportAction, decideFlagAction, decideReportsAction, decideReviewAction, refreshFlagsAction, retireQuestionAction } from "./actions";

export function ReviewButtons({ reviewId }: { reviewId: string }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function decide(status: "accepted" | "rejected") {
    setBusy(true);
    setError(null);
    try {
      const result = await decideReviewAction(reviewId, status);
      if (!result.ok) setError(result.message ?? "Could not save the decision.");
    } catch {
      setError("Network error. Please try again.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <div className="admin-actions">
        <button type="button" className="btn btn-primary" disabled={busy} onClick={() => void decide("accepted")}>
          Accept
        </button>
        <button type="button" className="btn btn-secondary" disabled={busy} onClick={() => void decide("rejected")}>
          Reject
        </button>
      </div>
      {error && (
        <p role="alert" className="error">
          {error}
        </p>
      )}
    </>
  );
}

/** Close one report about teaching, feedback, a tutor reply or a study note. */
export function ContentReportButtons({ reportId }: { reportId: string }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function decide(status: "reviewed" | "dismissed") {
    setBusy(true);
    setError(null);
    try {
      const result = await decideContentReportAction(reportId, status);
      if (!result.ok) setError(result.message ?? "Could not save the decision.");
    } catch {
      setError("Network error. Please try again.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <div className="admin-actions">
        <button type="button" className="btn btn-primary" disabled={busy} onClick={() => void decide("reviewed")}>
          Mark as handled
        </button>
        <button type="button" className="btn btn-secondary" disabled={busy} onClick={() => void decide("dismissed")}>
          Nothing wrong
        </button>
      </div>
      {error && (
        <p role="alert" className="error">
          {error}
        </p>
      )}
    </>
  );
}

/** Close a reported or flagged question: acted on, or nothing wrong. */
export function QuestionDecisionButtons({ questionId, flagReason }: { questionId: string; flagReason?: string }) {
  const [busy, setBusy] = useState(false);
  const [confirmRetire, setConfirmRetire] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function decide(status: "reviewed" | "dismissed") {
    setBusy(true);
    setError(null);
    try {
      const result = flagReason === undefined ? await decideReportsAction(questionId, status) : await decideFlagAction(questionId, flagReason, status);
      if (!result.ok) setError(result.message ?? "Could not save the decision.");
    } catch {
      setError("Network error. Please try again.");
    } finally {
      setBusy(false);
    }
  }

  async function retire() {
    setBusy(true);
    setError(null);
    try {
      const result = await retireQuestionAction(questionId);
      if (!result.ok) setError(result.message ?? "Could not retire the question.");
    } catch {
      setError("Network error. Please try again.");
    } finally {
      setBusy(false);
      setConfirmRetire(false);
    }
  }

  return (
    <>
      <div className="admin-actions">
        <button type="button" className="btn btn-primary" disabled={busy} onClick={() => void decide("reviewed")}>
          Mark as handled
        </button>
        <button type="button" className="btn btn-secondary" disabled={busy} onClick={() => void decide("dismissed")}>
          Nothing wrong
        </button>
        {confirmRetire ? (
          <>
            <button type="button" className="btn admin-btn-danger" disabled={busy} onClick={() => void retire()}>
              Confirm: never serve this question again
            </button>
            <button type="button" className="btn btn-secondary" disabled={busy} onClick={() => {
                setConfirmRetire(false);
              }}>
              Cancel
            </button>
          </>
        ) : (
          <button type="button" className="btn admin-btn-danger" disabled={busy} onClick={() => {
              setConfirmRetire(true);
            }}>
            Retire question
          </button>
        )}
      </div>
      {error && (
        <p role="alert" className="error">
          {error}
        </p>
      )}
    </>
  );
}

/** Runs the flagging rules over recent attempts on demand. */
export function RefreshFlagsButton() {
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  async function run() {
    setBusy(true);
    try {
      setMessage((await refreshFlagsAction()).message);
    } catch {
      setMessage("Network error. Please try again.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <button type="button" className="btn btn-secondary btn-sm" disabled={busy} onClick={() => void run()}>
        {busy ? "Checking..." : "Check recent answers for suspect questions"}
      </button>
      {message !== null && <p role="status">{message}</p>}
    </>
  );
}
