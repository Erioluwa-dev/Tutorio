"use client";

import { useActionState, useId, useState } from "react";
import { createCustomModuleAction, deleteCustomModuleAction } from "@/app/actions";
import { initialFormState } from "@/lib/form-state";
import "./custom-module.css";

const LEVELS = [100, 200, 300, 400, 500, 600] as const;

/**
 * "Add my own course" on My semester: a button that opens a short form, for a course the catalogue does not list. The
 * server action opens the new course page on success; a refusal comes back as one plain sentence in an alert.
 */
export function AddCustomCourseForm({ defaultInstitution = "", defaultOpen = false }: { defaultInstitution?: string; defaultOpen?: boolean }) {
  const id = useId();
  const [open, setOpen] = useState(defaultOpen);
  const [state, action, pending] = useActionState(createCustomModuleAction, initialFormState);
  if (!open) {
    return (
      <button type="button" className="btn btn-secondary btn-block" onClick={() => { setOpen(true); }}>
        Add my own course
      </button>
    );
  }
  return (
    <section className="panel custom-course" aria-labelledby={`${id}-heading`}>
      <h2 id={`${id}-heading`}>Add my own course</h2>
      <p className="help">For a course that is not in the list. Only you can see it. You can add up to 3 a day.</p>
      <form action={action}>
        <div className="field">
          <label htmlFor={`${id}-institution`}>School</label>
          <input id={`${id}-institution`} name="institution" type="text" maxLength={80} required defaultValue={defaultInstitution} autoComplete="organization" />
        </div>
        <div className="field">
          <label htmlFor={`${id}-code`}>Course code</label>
          <input id={`${id}-code`} name="code" type="text" maxLength={20} required placeholder="For example CSC201" autoCapitalize="characters" />
        </div>
        <div className="field">
          <label htmlFor={`${id}-title`}>Course title</label>
          <input id={`${id}-title`} name="title" type="text" maxLength={120} required />
        </div>
        <div className="field">
          <label htmlFor={`${id}-level`}>Level</label>
          <select id={`${id}-level`} name="level" defaultValue="100" required>
            {LEVELS.map((l) => (
              <option key={l} value={String(l)}>
                {String(l)} level
              </option>
            ))}
          </select>
        </div>
        <div className="field">
          <label htmlFor={`${id}-semester`}>Semester</label>
          <select id={`${id}-semester`} name="semester" defaultValue="first" required>
            <option value="first">First semester</option>
            <option value="second">Second semester</option>
          </select>
        </div>
        <div className="field">
          <label htmlFor={`${id}-units`}>Units (optional)</label>
          <input id={`${id}-units`} name="units" type="number" inputMode="numeric" min={0} max={30} step={1} />
        </div>
        {state.error !== null && (
          <p role="alert" className="error">
            {state.error}
          </p>
        )}
        <div className="custom-course-actions">
          <button type="submit" className="btn btn-primary" disabled={pending}>
            {pending ? "Adding..." : "Add course"}
          </button>
          <button type="button" className="btn btn-quiet" disabled={pending} onClick={() => { setOpen(false); }}>
            Cancel
          </button>
        </div>
      </form>
    </section>
  );
}

/** "Delete this course" on a custom course page; it asks first, since the course, its classes and its map all go. */
export function DeleteCourseControl({ moduleId, code }: { moduleId: string; code: string }) {
  const [confirming, setConfirming] = useState(false);
  const [state, action, pending] = useActionState(() => deleteCustomModuleAction(moduleId), initialFormState);
  return (
    <section className="custom-course-delete" aria-label="Delete this course">
      {confirming ? (
        <form action={action} className="drop-confirm">
          <p>Delete {code}, with its classes, files and topics? This cannot be undone.</p>
          <div className="custom-course-actions">
            <button type="submit" className="btn btn-danger" disabled={pending}>
              {pending ? "Deleting..." : "Yes, delete this course"}
            </button>
            <button type="button" className="btn btn-quiet" disabled={pending} onClick={() => { setConfirming(false); }}>
              Keep it
            </button>
          </div>
        </form>
      ) : (
        <button type="button" className="btn btn-quiet" onClick={() => { setConfirming(true); }}>
          Delete this course
        </button>
      )}
      {state.error !== null && (
        <p role="alert" className="error">
          {state.error}
        </p>
      )}
    </section>
  );
}
