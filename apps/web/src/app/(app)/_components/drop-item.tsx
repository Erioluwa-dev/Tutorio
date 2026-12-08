"use client";

import { useActionState, useState } from "react";
import { initialFormState, type FormState } from "@/lib/form-state";
import "./add-class.css";

/** `2026-11-03` as "Tue 3 Nov 2026". Read as UTC so the day never shifts with the viewer's time zone. */
export function classDate(takenOn: string): string {
  const date = new Date(`${takenOn}T00:00:00Z`);
  if (Number.isNaN(date.getTime())) return takenOn;
  return new Intl.DateTimeFormat("en-GB", { weekday: "short", day: "numeric", month: "short", year: "numeric", timeZone: "UTC" }).format(date);
}

/** One class in the list: title, day, file count, whether it is still being read, and a delete that asks first. */
export function DropItem({ title, takenOn, fileCount, status, deleteAction }: { title: string; takenOn: string; fileCount: number; status: "processing" | "ready"; deleteAction: () => Promise<FormState> }) {
  const [confirming, setConfirming] = useState(false);
  const [state, formAction, pending] = useActionState(() => deleteAction(), initialFormState);
  const files = `${String(fileCount)} ${fileCount === 1 ? "file" : "files"}`;
  return (
    <li className="drop-item">
      <h3>{title}</h3>
      <p className="drop-meta">
        <span>{classDate(takenOn)}</span>
        <span>{files}</span>
        <span className={`drop-status is-${status}`}>{status === "ready" ? "Ready" : "Processing"}</span>
      </p>
      {confirming ? (
        <form action={formAction} className="drop-confirm">
          <p>Delete &ldquo;{title}&rdquo; and its {files}? This cannot be undone.</p>
          <div className="drop-actions">
            <button type="submit" className="btn btn-danger btn-sm" disabled={pending}>
              {pending ? "Deleting..." : "Yes, delete"}
            </button>
            <button type="button" className="btn btn-quiet btn-sm" disabled={pending} onClick={() => { setConfirming(false); }}>
              Keep it
            </button>
          </div>
        </form>
      ) : (
        <div className="drop-actions">
          <button type="button" className="btn btn-quiet btn-sm" aria-label={`Delete ${title}`} onClick={() => { setConfirming(true); }}>
            Delete
          </button>
        </div>
      )}
      {state.error !== null && (
        <p role="alert" className="error">
          {state.error}
        </p>
      )}
    </li>
  );
}
