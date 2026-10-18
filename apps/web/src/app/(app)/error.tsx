"use client";

export default function AppError({ reset }: { error: Error & { digest?: string }; reset: () => void }) {
  return (
    <main role="alert" aria-labelledby="error-heading">
      <h1 id="error-heading">This page could not be loaded</h1>
      <p>Your progress is saved. Try again, or return to your dashboard.</p>
      <button type="button" onClick={reset}>
        Try again
      </button>
      <a className="button secondary" href="/dashboard">
        Back to dashboard
      </a>
    </main>
  );
}
