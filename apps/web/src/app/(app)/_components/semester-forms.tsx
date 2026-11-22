"use client";

import { useActionState } from "react";
import { enrolAllCompulsoryAction, enrolModuleAction, unenrolModuleAction } from "@/app/actions";
import { initialFormState } from "@/lib/learning-actions";

function FormError({ message }: { message: string | null }) {
  return (
    message !== null && (
      <p role="alert" className="error">
        {message}
      </p>
    )
  );
}

/** Enrol in, or leave, one course. The label names the course so screen readers can tell the buttons apart. */
export function EnrolToggleForm({ moduleId, code, enrolled }: { moduleId: string; code: string; enrolled: boolean }) {
  const [state, action, pending] = useActionState(enrolled ? unenrolModuleAction : enrolModuleAction, initialFormState);
  return (
    <form action={action}>
      <input type="hidden" name="moduleId" value={moduleId} />
      <button type="submit" className={enrolled ? "secondary small" : "small"} disabled={pending} aria-label={`${enrolled ? "Unenrol from" : "Enrol in"} ${code}`}>
        {pending ? "Saving..." : enrolled ? "Unenrol" : "Enrol"}
      </button>
      <FormError message={state.error} />
    </form>
  );
}

export function EnrolAllForm() {
  const [state, action, pending] = useActionState(enrolAllCompulsoryAction, initialFormState);
  return (
    <form action={action}>
      <button type="submit" disabled={pending}>
        {pending ? "Enrolling..." : "Enrol in all compulsory courses"}
      </button>
      <FormError message={state.error} />
    </form>
  );
}
