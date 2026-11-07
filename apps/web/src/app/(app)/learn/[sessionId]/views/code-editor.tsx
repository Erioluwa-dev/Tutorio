"use client";

import { useRef, type KeyboardEvent } from "react";

const INDENT = "    ";

/**
 * Answer box for programming questions (T-003): a monospace textarea named `response`, so it submits like the
 * other answer inputs. Tab inserts four spaces; Escape then Tab moves focus on, so keyboard users are not trapped.
 */
export function CodeEditor() {
  const escaped = useRef(false);

  function onKeyDown(e: KeyboardEvent<HTMLTextAreaElement>) {
    if (e.key === "Escape") {
      escaped.current = true;
      return;
    }
    if (e.key !== "Tab" || e.shiftKey || e.ctrlKey || e.altKey || e.metaKey) {
      escaped.current = false;
      return;
    }
    if (escaped.current) {
      escaped.current = false;
      return;
    }
    e.preventDefault();
    const box = e.currentTarget;
    box.setRangeText(INDENT, box.selectionStart, box.selectionEnd, "end");
  }

  return (
    <div className="field">
      <label htmlFor="response">Your Python code</label>
      <textarea
        id="response"
        name="response"
        rows={10}
        required
        maxLength={4000}
        spellCheck={false}
        autoCapitalize="off"
        autoCorrect="off"
        autoComplete="off"
        wrap="off"
        aria-describedby="code-editor-help"
        onKeyDown={onKeyDown}
        style={{ fontFamily: "ui-monospace, SFMono-Regular, Menlo, Consolas, monospace", fontSize: "0.9rem", tabSize: 4, overflowX: "auto" }}
      />
      <small id="code-editor-help" className="muted">
        Write a program that prints the answer. Tab inserts spaces; press Escape, then Tab, to move to the next control.
      </small>
    </div>
  );
}
