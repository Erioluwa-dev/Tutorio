"use client";

import { useId, useRef } from "react";
import type { QuestionCheck } from "@tutorio/learning";
import { KeyStatusBadge, UnverifiedKeyNotice } from "../../../_backend/key-status-badge";
import { openSheet, restoreFocus, sheetKey, type FocusTarget } from "../../../_components/sheet-focus";
import "../../../_components/report-sheet.css";
import "./check-sheet.css";

const STATUS_LINE: Record<QuestionCheck["status"], string> = {
  verified: "This answer passed our checks, so it counts toward your progress.",
  proposed: "This answer has not passed every check yet. Treat the marking with some care.",
  unkeyed: "This question has no checked answer yet.",
  disputed: "Someone has questioned this answer. We are looking into it.",
};

/**
 * The answer-status badge plus a "How we checked this" sheet (P-002): a modal dialog (focus stays inside, Escape and the
 * backdrop close it, focus returns to the trigger) listing the checks the question passed. It never shows the answer.
 */
export function CheckSheet({ check }: { check: QuestionCheck }) {
  const id = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const opener = useRef<FocusTarget | null>(null);

  function show(): void {
    if (dialog.current !== null) opener.current = openSheet(dialog.current, trigger.current);
  }
  function close(): void {
    dialog.current?.close();
  }

  return (
    <div className="check-sheet-root no-print">
      <KeyStatusBadge status={check.status} />
      <button ref={trigger} type="button" className="btn btn-quiet btn-sm check-trigger" aria-haspopup="dialog" onClick={show}>
        How we checked this
      </button>
      <dialog
        ref={dialog}
        className="report-sheet"
        aria-labelledby={`${id}-title`}
        aria-describedby={`${id}-status`}
        onClose={() => {
          restoreFocus(opener.current);
        }}
        onCancel={(e) => {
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
            <h2 id={`${id}-title`}>How we checked this</h2>
            <button type="button" className="icon-btn" aria-label="Close" onClick={close}>
              <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
                <path d="M6 6l12 12" />
                <path d="M18 6 6 18" />
              </svg>
            </button>
          </div>
          <p id={`${id}-status`} className="report-sheet-intro">
            <KeyStatusBadge status={check.status} /> {STATUS_LINE[check.status]}
          </p>
          {check.checks.length > 0 ? (
            <ul className="check-list">
              {check.checks.map((c) => (
                <li key={c}>
                  <span aria-hidden="true">✓ </span>
                  {c}
                </li>
              ))}
            </ul>
          ) : (
            <p className="muted">No automatic checks are recorded for this question.</p>
          )}
          <UnverifiedKeyNotice status={check.status} />
          <button type="button" className="btn btn-primary btn-block" onClick={close}>
            Done
          </button>
        </div>
      </dialog>
    </div>
  );
}
