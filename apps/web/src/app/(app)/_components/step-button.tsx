"use client";

import { useState, useTransition } from "react";
import type { FormState } from "@/lib/learning-actions";

interface Props {
  /** A server action already bound to its session id. */
  action: () => Promise<FormState>;
  label: string;
  pendingLabel?: string;
  secondary?: boolean;
}

export function StepButton({ action, label, pendingLabel = "Working...", secondary = false }: Props) {
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);

  function onClick() {
    setError(null);
    startTransition(async () => {
      try {
        const state = await action();
        setError(state.error);
      } catch {
        setError("Network error. Please try again.");
      }
    });
  }

  return (
    <span className="step">
      <button type="button" className={secondary ? "secondary" : undefined} onClick={onClick} disabled={pending}>
        {pending ? pendingLabel : label}
      </button>
      {error !== null && (
        <span role="alert" className="error">
          {error}
        </span>
      )}
    </span>
  );
}
