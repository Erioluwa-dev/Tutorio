"use client";

import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { openSheet, restoreFocus, sheetKey, type FocusTarget } from "./sheet-focus";
import "./report-sheet.css";

interface Props {
  /** Visible text on the quiet trigger button. */
  trigger: string;
  /** Extra words for screen readers after the trigger text, for a short trigger such as "Report" under a tutor reply. */
  triggerDetail?: string;
  /** The dialog's heading. */
  title: string;
  /** One line under the heading. */
  intro?: string;
  /** The caller's submit state: once true, the sheet shows the thanks state and the trigger becomes the thanks line. */
  sent: boolean;
  sentNote: string;
  /** The form. `close` is for its Cancel button. */
  children: (close: () => void) => ReactNode;
  className?: string;
}

/**
 * "Report a mistake" as a dialog (V-003): a bottom sheet on phones, a centred sheet on wide screens. Opening moves focus to
 * the first field; Escape, Cancel, the close button or a tap on the backdrop closes it and gives focus back to the trigger
 * (or to the thanks line once a report is sent). The form itself, its limits and its submit belong to the caller.
 */
export function ReportSheet({ trigger, triggerDetail, title, intro, sent, sentNote, children, className }: Props) {
  const id = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const opener = useRef<FocusTarget | null>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const sentRef = useRef<HTMLSpanElement>(null);
  const doneRef = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const [restore, setRestore] = useState(false);

  function show(): void {
    const el = dialog.current;
    if (el === null) return;
    opener.current = openSheet(el, triggerRef.current);
    setOpen(true);
  }

  function close(): void {
    dialog.current?.close();
  }

  // Sending swaps the form for the thanks state, which drops focus; move it to the button that closes the sheet.
  useEffect(() => {
    if (sent && open) doneRef.current?.focus();
  }, [sent, open]);

  // After a close has re-rendered (the trigger may now be the thanks line), give focus back.
  useEffect(() => {
    if (!restore) return;
    setRestore(false);
    restoreFocus(opener.current, sent ? sentRef.current : null);
  }, [restore, sent]);

  return (
    <div className={["report-sheet-root no-print", className].filter(Boolean).join(" ")}>
      {sent && !open ? (
        <span ref={sentRef} tabIndex={-1} role="status" className="report-sent">
          {sentNote}
        </span>
      ) : (
        <button ref={triggerRef} type="button" className="btn btn-quiet btn-sm report-trigger" aria-haspopup="dialog" onClick={show}>
          {trigger}
          {triggerDetail !== undefined && <span className="sr-only"> {triggerDetail}</span>}
        </button>
      )}
      <dialog
        ref={dialog}
        className="report-sheet"
        aria-labelledby={`${id}-title`}
        aria-describedby={intro === undefined ? undefined : `${id}-intro`}
        onClose={() => {
          setOpen(false);
          setRestore(true);
        }}
        onCancel={(e) => {
          // Escape: close through the same path as every other way out.
          e.preventDefault();
          close();
        }}
        onKeyDown={(e) => {
          if (dialog.current !== null && sheetKey(e.key, dialog.current)) e.preventDefault();
        }}
        onClick={(e) => {
          if (e.target === e.currentTarget) close();
        }}
      >
        <div className="report-sheet-body">
          <span className="report-sheet-handle" aria-hidden="true" />
          <div className="report-sheet-head">
            <h2 id={`${id}-title`}>{sent ? "Thanks, we will take a look" : title}</h2>
            <button type="button" className="icon-btn" aria-label="Close" onClick={close}>
              <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
                <path d="M6 6l12 12" />
                <path d="M18 6 6 18" />
              </svg>
            </button>
          </div>
          {sent ? (
            <div className="report-sheet-done">
              <span className="report-sheet-tick" aria-hidden="true">
                ✓
              </span>
              <p role="status">{sentNote}</p>
              <button ref={doneRef} type="button" className="btn btn-primary btn-block" onClick={close}>
                Done
              </button>
            </div>
          ) : (
            <>
              {intro !== undefined && (
                <p id={`${id}-intro`} className="report-sheet-intro">
                  {intro}
                </p>
              )}
              {children(close)}
            </>
          )}
        </div>
      </dialog>
    </div>
  );
}
