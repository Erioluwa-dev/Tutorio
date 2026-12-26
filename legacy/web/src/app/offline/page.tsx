import type { Metadata } from "next";
import { RetryButton, SavedNotesList } from "./saved-notes";
import "./offline.css";

export const metadata: Metadata = { title: "Offline · Tutorio" };
export const dynamic = "force-static";

/**
 * P-003: what the service worker shows for a page that needs the server when there is no connection. Static, so it is
 * cached at install; it holds nothing about the student. Saved notes are read from the browser's own cache.
 */
export default function OfflinePage() {
  return (
    <main id="main" tabIndex={-1} className="offline-page">
      <h1>You are offline</h1>
      <p>This page needs a connection. Your answers and progress are safe; nothing is lost.</p>
      <RetryButton />
      <section aria-labelledby="offline-notes-heading">
        <h2 id="offline-notes-heading">Saved notes</h2>
        <SavedNotesList />
      </section>
    </main>
  );
}
