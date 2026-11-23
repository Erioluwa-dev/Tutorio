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

/**
 * Enrol in, or leave, one course.
 * - In a course list (`toggle`): an Enrol / Enrolled toggle button. Its name stays "Enrolled in CODE" and `aria-pressed`
 *   carries the state, so screen readers hear "Enrolled in MTH101, toggle button, pressed"; pressing it again unenrols.
 * - Elsewhere (the not-enrolled course page): a plain "Enrol in CODE" button.
 */
export function EnrolToggleForm({ moduleId, code, enrolled, toggle = true }: { moduleId: string; code: string; enrolled: boolean; toggle?: boolean }) {
  const [state, action, pending] = useActionState(enrolled ? unenrolModuleAction : enrolModuleAction, initialFormState);
  return (
    <form action={action} className="enrol-form">
      <input type="hidden" name="moduleId" value={moduleId} />
      {toggle ? (
        <button
          type="submit"
          className={`btn btn-sm enrol-toggle ${enrolled ? "is-on" : "btn-primary"}`}
          disabled={pending}
          aria-pressed={enrolled}
          aria-label={`Enrolled in ${code}`}
        >
          {pending ? "Saving..." : enrolled ? "Enrolled" : "Enrol"}
        </button>
      ) : (
        <button type="submit" className="btn btn-primary" disabled={pending}>
          {pending ? "Saving..." : enrolled ? `Unenrol from ${code}` : `Enrol in ${code}`}
        </button>
      )}
      <FormError message={state.error} />
    </form>
  );
}

/** `accent` inside the forest summary card, primary elsewhere. */
export function EnrolAllForm({ accent = false }: { accent?: boolean }) {
  const [state, action, pending] = useActionState(enrolAllCompulsoryAction, initialFormState);
  return (
    <form action={action}>
      <button type="submit" className={`btn ${accent ? "btn-accent" : "btn-primary"}`} disabled={pending}>
        {pending ? "Enrolling..." : "Enrol in all compulsory"}
      </button>
      <FormError message={state.error} />
    </form>
  );
}
