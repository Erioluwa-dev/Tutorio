"use client";

import { useActionState, useState } from "react";
import { initialFormState, type FormState } from "@/lib/form-state";
import { classDate, dropStatusLabel } from "./drop-format";
import "./add-class.css";

/** One class in the list: title (a link to its page when `href` is given), day, file count, state, and a delete that asks first. */
export function DropItem({ title, takenOn, fileCount, status, needsFiles = false, href, deleteAction }: { title: string; takenOn: string; fileCount: number; status: "processing" | "ready"; needsFiles?: boolean; href?: string; deleteAction: () => Promise<FormState> }) {
  const [confirming, setConfirming] = useState(false);
  const [state, formAction, pending] = useActionState(() => deleteAction(), initialFormState);
  const files = `${String(fileCount)} ${fileCount === 1 ? "file" : "files"}`;
  return (
    <li className="drop-item">
      <h3>{href === undefined ? title : <a href={href}>{title}</a>}</h3>
      <p className="drop-meta">
        <span>{classDate(takenOn)}</span>
        <span>{files}</span>
        <span className={`drop-status is-${needsFiles ? "needs" : status}`}>{dropStatusLabel(status, needsFiles)}</span>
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
