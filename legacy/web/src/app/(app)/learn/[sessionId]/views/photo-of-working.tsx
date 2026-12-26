"use client";

import { useId, useRef, useState } from "react";
import { mergeWorking, UNREADABLE_NOTE, WORKING_PHOTO_CHECK_NOTE, WORKING_PHOTO_MAX_BYTES, WORKING_PHOTO_NOTICE } from "@/lib/working-photo-text";

type Status =
  | { kind: "idle" }
  | { kind: "reading" }
  | { kind: "filled"; unreadable: boolean }
  | { kind: "problem"; message: string };

/** Puts text in the uncontrolled working textarea the way typing would, so the form and other listeners see it. */
function writeToField(el: HTMLTextAreaElement, value: string): void {
  Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set?.call(el, value);
  el.dispatchEvent(new Event("input", { bubbles: true }));
}

const NETWORK = "We could not reach the server. Check your connection, or type your working instead.";

/**
 * "Add a photo of your working" (T-004). The photo is sent to our server, typed out, and discarded; the typed-out
 * lines fill the working field for the student to check and edit. Only that text is submitted with the answer: the
 * file input has no `name`, so the browser never attaches the photo to the answer form.
 */
export function PhotoOfWorking({ sessionId, targetId }: { sessionId: string; targetId: string }) {
  const inputId = useId();
  const noticeId = useId();
  const input = useRef<HTMLInputElement>(null);
  const [status, setStatus] = useState<Status>({ kind: "idle" });
  const reading = status.kind === "reading";

  async function onChange(): Promise<void> {
    const file = input.current?.files?.[0];
    if (file === undefined) return;
    if (file.size > WORKING_PHOTO_MAX_BYTES) {
      setStatus({ kind: "problem", message: "That photo is larger than 10 MB. Try a smaller one." });
      if (input.current) input.current.value = "";
      return;
    }
    setStatus({ kind: "reading" });
    try {
      const body = new FormData();
      body.append("photo", file);
      const res = await fetch(`/api/learn/${encodeURIComponent(sessionId)}/working-photo`, { method: "POST", body });
      const data = (await res.json()) as { lines?: string[]; legible?: boolean; message?: string; error?: string };
      if (!res.ok || data.lines === undefined) {
        setStatus({ kind: "problem", message: data.error ?? "Something went wrong. Please try again." });
        return;
      }
      if (!data.legible || data.lines.length === 0) {
        setStatus({ kind: "problem", message: data.message ?? "We could not read any working in that photo." });
        return;
      }
      const field = document.getElementById(targetId);
      if (field instanceof HTMLTextAreaElement) {
        writeToField(field, mergeWorking(field.value, data.lines, field.maxLength >= 0 ? field.maxLength : 4000));
        field.focus();
      }
      setStatus({ kind: "filled", unreadable: data.lines.some((l) => l.includes("[?]")) });
    } catch {
      setStatus({ kind: "problem", message: NETWORK });
    } finally {
      // Forget the file so choosing the same photo again still fires a change event.
      if (input.current) input.current.value = "";
    }
  }

  return (
    <div className="photo-of-working no-print">
      <p id={noticeId} className="notice">
        {WORKING_PHOTO_NOTICE}
      </p>
      <div className="field">
        <label htmlFor={inputId}>Add a photo of your working</label>
        <input
          ref={input}
          id={inputId}
          type="file"
          accept="image/*"
          capture="environment"
          disabled={reading}
          aria-describedby={noticeId}
          onChange={() => void onChange()}
        />
      </div>
      <div role="status" aria-live="polite">
        {status.kind === "reading" && <p className="muted">Reading your photo...</p>}
        {status.kind === "filled" && (
          <p>
            <strong>{WORKING_PHOTO_CHECK_NOTE}</strong> We typed it into the box above; edit anything that is wrong.
            {status.unreadable && ` ${UNREADABLE_NOTE}`}
          </p>
        )}
        {status.kind === "problem" && <p className="error">{status.message}</p>}
      </div>
    </div>
  );
}
