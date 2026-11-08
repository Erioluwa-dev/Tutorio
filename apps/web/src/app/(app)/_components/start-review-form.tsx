"use client";

import { useActionState } from "react";
import { startReviewAction } from "@/app/actions";
import { initialFormState } from "@/lib/learning-actions";

/** Opens the course's review session (or resumes the one already open). */
export function StartReviewForm({ courseId, label, secondary = false }: { courseId: string; label: string; secondary?: boolean }) {
  const [state, action, pending] = useActionState(startReviewAction, initialFormState);
  return (
    <form action={action}>
      <input type="hidden" name="courseId" value={courseId} />
      <button type="submit" className={secondary ? "secondary" : undefined} disabled={pending}>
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
