"use client";

import { useActionState, type ReactNode } from "react";
import type { KeyReviewDecision } from "@tutorio/learning";
import { reviewKeyAction } from "../actions";

export function DecisionForm({ questionId, requestId, kind, expectedLastDecisionAt = null, children, label, buttonClass }: {
  questionId: string;
  requestId: string;
  kind: KeyReviewDecision["kind"];
  expectedLastDecisionAt?: string | null;
  children?: ReactNode;
  label: string;
  buttonClass: string;
}) {
  const [state, action, pending] = useActionState(reviewKeyAction.bind(null, questionId, requestId, kind, expectedLastDecisionAt), null);
  return (
    <form action={action} onSubmit={kind === "retire" ? (event) => {
      if (!window.confirm("Retire this question permanently?")) event.preventDefault();
    } : undefined}>
      {children}
      <button type="submit" className={`btn ${buttonClass}`} disabled={pending}>{pending ? "Saving…" : label}</button>
      {state !== null && <p role={state.ok ? "status" : "alert"} className={state.ok ? "help" : "error"}>{state.message}</p>}
    </form>
  );
}
