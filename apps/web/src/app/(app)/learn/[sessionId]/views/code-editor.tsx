"use client";

import { useRef, type KeyboardEvent } from "react";
import type { CodeLanguage } from "@tutorio/core";

const INDENT = "    ";

/**
 * Answer box for programming questions (T-003): a monospace textarea named `response`, so it submits like the
 * other answer inputs. Tab inserts four spaces; Escape then Tab moves focus on, so keyboard users are not trapped.
 */
const LANGUAGE_NAME: Record<CodeLanguage, string> = { python: "Python", c: "C", sql: "SQL", javascript: "JavaScript" };

export function CodeEditor({ language = "python" }: { language?: CodeLanguage }) {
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
      <label htmlFor="response">Your {LANGUAGE_NAME[language]} code</label>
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
        {language === "sql" ? "Write the SQL query; its tab-separated result is checked against the expected output. " : language === "javascript" ? "Write JavaScript that prints the answer with console.log. " : language === "c" ? "Write a complete C program, including #include lines and main, that prints the answer. " : "Write a program that prints the answer. "}Tab inserts spaces; press Escape, then Tab, to move to the next control.
      </small>
    </div>
  );
}
