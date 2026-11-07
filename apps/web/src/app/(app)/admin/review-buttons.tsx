"use client";

import { useState } from "react";
import { decideReviewAction } from "./actions";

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
      <div className="links">
        <button type="button" disabled={busy} onClick={() => void decide("accepted")}>
          Accept
        </button>
        <button type="button" className="secondary" disabled={busy} onClick={() => void decide("rejected")}>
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
