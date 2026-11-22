"use client";

import { useActionState, useState } from "react";
import { DEFAULT_MATERIAL_KIND, MATERIAL_KINDS, MATERIAL_KIND_LABELS, suggestMaterialKind, type MaterialKind } from "@tutorio/core";
import { initialFormState, type FormState } from "@/lib/learning-actions";

type Action = (prev: FormState, form: FormData) => Promise<FormState>;

/**
 * Upload form shared by a course's materials page and a module's page. `action` is a server action already bound to
 * its course or module. Choosing a file preselects a kind from its name (fixed rules, no model); the student can
 * change it before uploading, and what they send is what is stored.
 */
export function UploadForm({ action, notice, accept }: { action: Action; notice: string; accept: string }) {
  const [state, formAction, pending] = useActionState(action, initialFormState);
  const [kind, setKind] = useState<MaterialKind>(DEFAULT_MATERIAL_KIND);
  const [suggested, setSuggested] = useState<MaterialKind | null>(null);
  return (
    <form
      action={formAction}
      onReset={() => {
        setKind(DEFAULT_MATERIAL_KIND);
        setSuggested(null);
      }}
    >
      <p>{notice}</p>
      <p>
        <label>
          Choose a file (PDF, Word, PNG, JPEG, WebP or HEIC, up to 10 MB)
          <br />
          <input
            type="file"
            name="file"
            accept={accept}
            required
            onChange={(e) => {
              const name = e.currentTarget.files?.[0]?.name;
              const next = name === undefined ? null : suggestMaterialKind(name);
              setSuggested(next);
              setKind(next ?? DEFAULT_MATERIAL_KIND);
            }}
          />
        </label>
      </p>
      <div className="field">
        <label htmlFor="material-kind">What is this file?</label>
        <select
          id="material-kind"
          name="kind"
          value={kind}
          onChange={(e) => {
            setKind(e.currentTarget.value as MaterialKind);
          }}
          aria-describedby="material-kind-hint"
        >
          {MATERIAL_KINDS.map((k) => (
            <option key={k} value={k}>
              {MATERIAL_KIND_LABELS[k]}
            </option>
          ))}
        </select>
        <p id="material-kind-hint" className="muted" aria-live="polite">
          {suggested === null
            ? "Pick the closest match. This helps us use the file in the right way."
            : kind === suggested
              ? `We guessed "${MATERIAL_KIND_LABELS[suggested]}" from the file name. Change it if that is wrong.`
              : `You changed this from our guess, "${MATERIAL_KIND_LABELS[suggested]}".`}
        </p>
      </div>
      <button type="submit" disabled={pending}>
        {pending ? "Uploading and reading..." : "Upload"}
      </button>
      {pending && <p role="status">Reading your file. This can take up to a minute for scans and photos.</p>}
      {state.error && (
        <p role="alert" className="error">
          {state.error}
        </p>
      )}
    </form>
  );
}

/** `action` is a server action already bound to the upload. */
export function DeleteButton({ action, fileName }: { action: () => Promise<FormState>; fileName: string }) {
  const [state, formAction, pending] = useActionState(() => action(), initialFormState);
  return (
    <form action={formAction}>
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
