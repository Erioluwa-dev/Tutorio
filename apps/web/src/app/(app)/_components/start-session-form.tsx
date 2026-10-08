"use client";

import { useActionState } from "react";
import { startSessionAction } from "@/app/actions";
import { initialFormState } from "@/lib/learning-actions";

export function StartSessionForm({
  courseId,
  conceptId,
  label,
}: {
  courseId: string;
  conceptId?: string;
  label: string;
}) {
  const [state, action, pending] = useActionState(startSessionAction, initialFormState);
  return (
    <form action={action}>
      <input type="hidden" name="courseId" value={courseId} />
      {conceptId !== undefined && <input type="hidden" name="targetConceptId" value={conceptId} />}
      <button type="submit" disabled={pending}>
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
