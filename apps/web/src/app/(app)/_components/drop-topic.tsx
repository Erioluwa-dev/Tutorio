"use client";

import { useActionState, type ReactNode } from "react";
import { initialFormState, type FormState } from "@/lib/form-state";
import "./drop-page.css";

/** One topic the class touched that the module map does not cover: the student keeps it or sets it aside. */
export function DropTopic({ name, description, passageCount, status, study, accept, dismiss }: {
  name: string;
  description: string;
  passageCount: number;
  status: "proposed" | "accepted" | "dismissed";
  /** The "Study this topic" control, given only for an accepted topic that has its private concept; it owns its own errors. */
  study?: ReactNode;
  accept: () => Promise<FormState>;
  dismiss: () => Promise<FormState>;
}) {
  const [acceptState, acceptForm, accepting] = useActionState(() => accept(), initialFormState);
  const [dismissState, dismissForm, dismissing] = useActionState(() => dismiss(), initialFormState);
  const busy = accepting || dismissing;
  const error = acceptState.error ?? dismissState.error;
  return (
    <li className="drop-topic">
      <h3>{name}</h3>
      <p>{description}</p>
      <p className="drop-meta">
        <span>{passageCount === 1 ? "1 passage" : `${String(passageCount)} passages`}</span>
        {status !== "proposed" && <span className="drop-status">{status === "accepted" ? "Added to your topics" : "Dismissed"}</span>}
      </p>
      {status === "accepted" && study}
      {status === "proposed" && (
        <div className="drop-actions">
          <form action={acceptForm}>
            <button type="submit" className="btn btn-primary btn-sm" disabled={busy} aria-label={`Accept ${name}`}>
              {accepting ? "Accepting..." : "Accept"}
            </button>
          </form>
          <form action={dismissForm}>
            <button type="submit" className="btn btn-quiet btn-sm" disabled={busy} aria-label={`Dismiss ${name}`}>
              {dismissing ? "Dismissing..." : "Dismiss"}
            </button>
          </form>
        </div>
      )}
      {error !== null && (
        <p role="alert" className="error">
          {error}
        </p>
      )}
    </li>
  );
}
