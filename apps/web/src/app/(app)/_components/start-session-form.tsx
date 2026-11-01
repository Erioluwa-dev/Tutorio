"use client";

import { useActionState } from "react";
import { startSessionAction } from "@/app/actions";
import { initialFormState } from "@/lib/learning-actions";

export function StartSessionForm({
  courseId,
  conceptId,
  label,
  variant,
}: {
  courseId: string;
  conceptId?: string;
  label: string;
  variant?: "quiet" | undefined;
}) {
  const [state, action, pending] = useActionState(startSessionAction, initialFormState);
  return (
    <form action={action} className="inline-form">
      <input type="hidden" name="courseId" value={courseId} />
      {conceptId !== undefined && <input type="hidden" name="targetConceptId" value={conceptId} />}
      <button type="submit" className={variant} disabled={pending}>
        {pending ? "Starting..." : label}
      </button>
      {state.error && (
        <p role="alert" className="error">
          {state.error}
        </p>
      )}
    </form>
  );
}
