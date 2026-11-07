"use client";

import { useActionState } from "react";
import { initialFormState } from "@/lib/learning-actions";
import { deleteMaterialAction } from "./actions";

export function DeleteButton({ courseId, uploadId, fileName }: { courseId: string; uploadId: string; fileName: string }) {
  const [state, action, pending] = useActionState(() => deleteMaterialAction(courseId, uploadId), initialFormState);
  return (
    <form action={action}>
      <button type="submit" className="secondary" disabled={pending} aria-label={`Delete ${fileName}`}>
        {pending ? "Deleting..." : "Delete"}
      </button>
      {state.error && (
        <p role="alert" className="error">
          {state.error}
        </p>
      )}
    </form>
  );
}
