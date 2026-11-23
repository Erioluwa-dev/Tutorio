"use client";

import { useActionState, type ReactNode } from "react";
import { startReviewAction } from "@/app/actions";
import { initialFormState } from "@/lib/learning-actions";

/**
 * Opens the course's review session (or resumes the one already open). `className` replaces the button's classes, for
 * example `btn btn-accent` in a highlight card or `row-link` for a whole-row target; `children` replaces its content.
 */
export function StartReviewForm({
  courseId,
  label,
  secondary = false,
  className,
  children,
}: {
  courseId: string;
  label: string;
  secondary?: boolean;
  className?: string;
  children?: ReactNode;
}) {
  const [state, action, pending] = useActionState(startReviewAction, initialFormState);
  return (
    <form action={action}>
      <input type="hidden" name="courseId" value={courseId} />
      <button type="submit" className={className ?? (secondary ? "secondary" : undefined)} disabled={pending}>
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
