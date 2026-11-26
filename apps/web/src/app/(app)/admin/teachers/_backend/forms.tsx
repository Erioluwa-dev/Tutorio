"use client";

import { useActionState } from "react";
import { grantTeacherAction, revokeTeacherAction, type TeacherActionState } from "../actions";

function Feedback({ state }: { state: TeacherActionState }) {
  if (state === null) return null;
  return <p role={state.ok ? "status" : "alert"} className={state.ok ? "help" : "error"}>{state.message}</p>;
}

export function TeacherGrantForm({ institutions }: { institutions: string[] }) {
  const [state, action, pending] = useActionState(grantTeacherAction, null);
  return (
    <form action={action}>
      <div className="field">
        <label htmlFor="teacher-email">Existing account email</label>
        <input id="teacher-email" name="email" type="email" autoComplete="off" required maxLength={254} />
      </div>
      <div className="field">
        <label htmlFor="teacher-institution">Institution</label>
        <select id="teacher-institution" name="institution" defaultValue="" required>
          <option value="" disabled>Choose an institution</option>
          {institutions.map((institution) => <option value={institution} key={institution}>{institution}</option>)}
        </select>
      </div>
      <div className="field">
        <label htmlFor="teacher-codes">Module codes (optional)</label>
        <input id="teacher-codes" name="moduleCodes" maxLength={1500} aria-describedby="teacher-codes-help" />
        <p id="teacher-codes-help" className="help">Separate codes with commas. Leave this empty to grant access to every module at the institution.</p>
      </div>
      <button type="submit" className="btn btn-primary" disabled={pending}>{pending ? "Granting…" : "Grant teacher access"}</button>
      <Feedback state={state} />
    </form>
  );
}

export function TeacherRevokeForm({ grantId, email }: { grantId: string; email: string }) {
  const [state, action, pending] = useActionState(revokeTeacherAction.bind(null, grantId), null);
  return (
    <form action={action}>
      <button type="submit" className="btn btn-danger" disabled={pending} aria-label={`Revoke teacher access for ${email}`}>
        {pending ? "Revoking…" : "Revoke"}
      </button>
      <Feedback state={state} />
    </form>
  );
}
