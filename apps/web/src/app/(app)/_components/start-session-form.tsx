"use client";

import { useActionState } from "react";
import { startSessionAction } from "@/app/actions";
import { initialFormState } from "@/lib/learning-actions";

export function StartSessionForm({
  courseId,
  conceptId,
  label,
  secondary = false,
  small = false,
}: {
  courseId: string;
  conceptId?: string;
  label: string;
  secondary?: boolean;
  small?: boolean;
}) {
  const [state, action, pending] = useActionState(startSessionAction, initialFormState);
  const classes = [secondary ? "secondary" : "", small ? "small" : ""].filter((c) => c !== "").join(" ");
  return (
    <form action={action}>
      <input type="hidden" name="courseId" value={courseId} />
      {conceptId !== undefined && <input type="hidden" name="targetConceptId" value={conceptId} />}
      <button type="submit" className={classes === "" ? undefined : classes} disabled={pending}>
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
