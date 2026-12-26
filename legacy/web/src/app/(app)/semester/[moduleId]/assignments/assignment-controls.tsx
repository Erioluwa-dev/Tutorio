"use client";

import { useActionState } from "react";
import { confirmAssignmentAction, setAssignmentModeAction } from "./actions";

type ActionResult<T = null> = { ok: true; value: T } | { ok: false; message: string } | null;

export function AssignmentConfirmForm({ moduleId, assignmentId }: { moduleId: string; assignmentId: string }) {
  const action = async (_previous: ActionResult, _form: FormData) => confirmAssignmentAction(moduleId, assignmentId);
  const [result, confirm, pending] = useActionState(action, null);

  return <form className="assignment-confirm" action={confirm}>
    <button className="btn btn-primary btn-lg" type="submit" disabled={pending}>
      {pending ? "Confirming questions…" : "Confirm assignment"}
    </button>
    {pending && <p className="assignment-pending" aria-live="polite">Saving your confirmation…</p>}
    {result?.ok === false && <p className="assignment-error" role="alert">{result.message}</p>}
  </form>;
}

export function AssignmentModeToggle({ moduleId, assignmentId, mode }: { moduleId: string; assignmentId: string; mode: "guided" | "help" }) {
  const action = async (_previous: ActionResult<{ mode: "guided" | "help"; notice: string }>, form: FormData) => setAssignmentModeAction(moduleId, assignmentId, form);
  const [result, saveMode, pending] = useActionState(action, null);

  return <>
    <form action={saveMode}>
      <div className="assignment-toggle" role="group" aria-label="How Tutorio helps">
        {(["guided", "help"] as const).map((option) => <button
          key={option}
          className={`assignment-toggle-option${mode === option ? " is-active" : ""}`}
          type="submit"
          name="mode"
          value={option}
          aria-pressed={mode === option}
          disabled={pending}
        >{option === "guided" ? "Guided" : "Help"}</button>)}
      </div>
    </form>
    {pending && <p className="assignment-pending" aria-live="polite">Saving your mode…</p>}
    {result?.ok === false && <p className="assignment-error" role="alert">{result.message}</p>}
  </>;
}
