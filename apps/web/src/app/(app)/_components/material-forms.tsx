"use client";

import { useActionState, useState } from "react";
import { DEFAULT_MATERIAL_KIND, MATERIAL_KINDS, MATERIAL_KIND_LABELS, suggestMaterialKind, type MaterialKind } from "@tutorio/core";
import { initialFormState, type FormState } from "@/lib/learning-actions";
import "./materials.css";

type Action = (prev: FormState, form: FormData) => Promise<FormState>;

/**
 * One line under each kind, saying what the file is. Deliberately not what we do with it: today every kind is read
 * the same way, and past-paper extraction, mark schemes and exam dates come in later tasks.
 */
export const MATERIAL_KIND_HINTS: Record<MaterialKind, string> = {
  syllabus: "The topics the course covers",
  notes: "Slides, handouts or class notes",
  past_paper: "Questions from earlier exams",
  mark_scheme: "Answers or a marking guide",
  assignment: "Coursework you were set",
  timetable: "Lecture or exam dates",
  other: "Anything else for this course",
};

export function kindHint(kind: MaterialKind, suggested: MaterialKind | null): string {
  if (suggested === null) return "Pick the closest match. This helps us use the file in the right way.";
  return kind === suggested
    ? `We guessed "${MATERIAL_KIND_LABELS[suggested]}" from the file name. Change it if that is wrong.`
    : `You changed this from our guess, "${MATERIAL_KIND_LABELS[suggested]}".`;
}

/**
 * The kind picker: a real radio group (one `name`, native arrow-key movement, Space to choose) drawn as tiles.
 * The native radio stays visible in the tile's corner, so the choice never depends on colour; the whole tile is its
 * label, and the focus ring and the checked look come from `:has()` on the tile.
 */
export function KindTiles({ value, suggested, onChange }: { value: MaterialKind; suggested: MaterialKind | null; onChange: (kind: MaterialKind) => void }) {
  return (
    <fieldset className="kind-tiles" aria-describedby="material-kind-hint">
      <legend>What is this file?</legend>
      <p id="material-kind-hint" className="help" aria-live="polite">
        {kindHint(value, suggested)}
      </p>
      <div className="kind-grid">
        {MATERIAL_KINDS.map((k) => (
          <label key={k} className="kind-tile">
            <input
              type="radio"
              name="kind"
              value={k}
              checked={value === k}
              onChange={() => {
                onChange(k);
              }}
            />
            <span className="kind-tile-label">{MATERIAL_KIND_LABELS[k]}</span>
            <span className="kind-tile-hint">{MATERIAL_KIND_HINTS[k]}</span>
          </label>
        ))}
      </div>
    </fieldset>
  );
}

function size(bytes: number): string {
  return bytes >= 1024 * 1024 ? `${(bytes / (1024 * 1024)).toFixed(1)} MB` : `${String(Math.max(1, Math.round(bytes / 1024)))} KB`;
}

/**
 * Upload form shared by a course's materials page and a module's page. `action` is a server action already bound to
 * its course or module. Choosing a file preselects a kind from its name (fixed rules, no model); the student can
 * change it before uploading, and what they send is what is stored.
 */
export function UploadForm({ action, notice, accept }: { action: Action; notice: string; accept: string }) {
  const [state, formAction, pending] = useActionState(action, initialFormState);
  const [kind, setKind] = useState<MaterialKind>(DEFAULT_MATERIAL_KIND);
  const [suggested, setSuggested] = useState<MaterialKind | null>(null);
  const [chosen, setChosen] = useState<{ name: string; bytes: number } | null>(null);
  return (
    <form
      action={formAction}
      className="upload-form"
      onReset={() => {
        setKind(DEFAULT_MATERIAL_KIND);
        setSuggested(null);
        setChosen(null);
      }}
    >
      <p className="help">{notice}</p>
      <label className={`file-pick${chosen === null ? "" : " has-file"}`}>
        <span className="file-pick-badge" aria-hidden="true">
          {chosen === null ? "+" : (chosen.name.split(".").pop() ?? "").slice(0, 4).toUpperCase() || "FILE"}
        </span>
        <span className="file-pick-body">
          <span className="file-pick-title">{chosen === null ? "Choose a file" : chosen.name}</span>
          <span className="file-pick-meta">{chosen === null ? "PDF, Word, PNG, JPEG, WebP or HEIC, up to 10 MB" : size(chosen.bytes)}</span>
        </span>
        <span className="file-pick-action" aria-hidden="true">
          {chosen === null ? "Browse" : "Change"}
        </span>
        <input
          className="file-pick-input"
          type="file"
          name="file"
          accept={accept}
          required
          aria-label={chosen === null ? "Choose a file (PDF, Word, PNG, JPEG, WebP or HEIC, up to 10 MB)" : `Change file, ${chosen.name} chosen`}
          onChange={(e) => {
            const file = e.currentTarget.files?.[0];
            const next = file === undefined ? null : suggestMaterialKind(file.name);
            setChosen(file === undefined ? null : { name: file.name, bytes: file.size });
            setSuggested(next);
            setKind(next ?? DEFAULT_MATERIAL_KIND);
          }}
        />
      </label>
      <KindTiles value={kind} suggested={suggested} onChange={setKind} />
      <button type="submit" className="btn btn-primary btn-block" disabled={pending}>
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
      <button type="submit" className="btn btn-quiet btn-sm" disabled={pending} aria-label={`Delete ${fileName}`}>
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
