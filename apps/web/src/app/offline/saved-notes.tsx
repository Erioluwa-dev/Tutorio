"use client";

import { useEffect, useState } from "react";
import { NOTES_CACHE, savedNotesLinks } from "@/lib/offline-cache";

/** Reloads the page the student was trying to open; it works again once the connection is back. */
export function RetryButton() {
  return (
    <button
      type="button"
      className="btn btn-primary"
      onClick={() => {
        window.location.reload();
      }}
    >
      Try again
    </button>
  );
}

/** Lists the notes pages this phone has saved. Only this browser's cache is read; nothing is fetched. */
export function SavedNotesList() {
  const [links, setLinks] = useState<{ href: string; label: string }[] | null>(null);

  useEffect(() => {
    if (!("caches" in window)) {
      setLinks([]);
      return;
    }
    window.caches
      .open(NOTES_CACHE)
      .then((cache) => cache.keys())
      .then((requests) => {
        setLinks(savedNotesLinks(requests.map((r) => r.url)));
      })
      .catch((error: unknown) => {
        console.warn("Could not read saved notes", error);
        setLinks([]);
      });
  }, []);

  if (links === null) return <p className="muted">Looking for saved notes…</p>;
  if (links.length === 0) return <p className="muted">No notes saved on this device yet. Notes you open while online are kept here.</p>;
  return (
    <ul className="offline-notes">
      {links.map((l) => (
        <li key={l.href}>
          {/* A full page load, so the service worker answers from its cache. */}
          <a className="btn btn-secondary btn-block" href={l.href}>
            {l.label}
          </a>
        </li>
      ))}
    </ul>
  );
}
