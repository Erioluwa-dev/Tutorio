"use client";

import { useState, useTransition } from "react";
import type { FormState } from "@/lib/learning-actions";

interface Props {
  /** A server action already bound to its session id. */
  action: () => Promise<FormState>;
  label: string;
  pendingLabel?: string;
  secondary?: boolean;
  /** Button classes from the design system (for example "btn btn-primary"); overrides `secondary` when given. */
  className?: string;
}

export function StepButton({ action, label, pendingLabel = "Working...", secondary = false, className }: Props) {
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
      <button type="button" className={className ?? (secondary ? "secondary" : undefined)} onClick={onClick} disabled={pending}>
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
