"use client";

import { useActionState, type ReactNode } from "react";
import { startSessionAction } from "@/app/actions";
import { initialFormState } from "@/lib/learning-actions";

export function StartSessionForm({
  courseId,
  conceptId,
  label,
  secondary = false,
  small = false,
  className,
  children,
}: {
  courseId: string;
  conceptId?: string;
  label: string;
  secondary?: boolean;
  small?: boolean;
  /** Replaces the classes from `secondary` and `small`, for example `btn btn-accent` or `row-link`. */
  className?: string;
  /** Replaces the label as the button's content. */
  children?: ReactNode;
}) {
  const [state, action, pending] = useActionState(startSessionAction, initialFormState);
  const classes = className ?? [secondary ? "secondary" : "", small ? "small" : ""].filter((c) => c !== "").join(" ");
  return (
    <form action={action}>
      <input type="hidden" name="courseId" value={courseId} />
      {conceptId !== undefined && <input type="hidden" name="targetConceptId" value={conceptId} />}
      <button type="submit" className={classes === "" ? undefined : classes} disabled={pending}>
        {pending ? "Starting..." : (children ?? label)}
      </button>
      {state.error && (
        <p role="alert" className="error">
          {state.error}
        </p>
      )}
    </form>
  );
}
