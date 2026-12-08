"use client";

import { useId, useState, type ClipboardEvent } from "react";
import { MAX_OUTLINE_MODULES, OUTLINE_TOO_LONG_MESSAGE } from "@tutorio/core";
import { parseOutline, type Outline } from "@/lib/outline-parse";

export function outlineSummary(outline: Outline): string {
  const topics = outline.modules.reduce((n, m) => n + m.topics.length, 0);
  if (outline.modules.length === 0) return "No outline found yet. Headings, numbered lines or bullets work best.";
  const m = outline.modules.length;
  const found = `Found ${String(m)} ${m === 1 ? "module" : "modules"} (limit ${String(MAX_OUTLINE_MODULES)}) and ${String(topics)} ${topics === 1 ? "topic" : "topics"}.`;
  return m > MAX_OUTLINE_MODULES ? `${found} ${OUTLINE_TOO_LONG_MESSAGE}` : `${found} Check them below, then confirm.`;
}

/** The parsed modules for the student to check. Over the module limit it says so and the confirm button stays off. */
export function OutlineReview({ outline, onUse }: { outline: Outline; onUse: () => void }) {
  const id = useId();
  const over = outline.modules.length > MAX_OUTLINE_MODULES;
  return (
    <div className="panel" role="group" aria-labelledby={`${id}-review`}>
      <h2 id={`${id}-review`}>Check your outline</h2>
      <p role={over ? "alert" : undefined} className="help">
        {String(outline.modules.length)} of {String(MAX_OUTLINE_MODULES)} modules allowed.
        {over && ` ${OUTLINE_TOO_LONG_MESSAGE}`}
      </p>
      <ol>
        {outline.modules.map((m, i) => (
          <li key={`${String(i)}-${m.title}`}>
            <strong>{m.title}</strong>
            {m.topics.length > 0 && (
              <ul>
                {m.topics.map((t, j) => (
                  <li key={`${String(j)}-${t}`}>{t}</li>
                ))}
              </ul>
            )}
          </li>
        ))}
      </ol>
      {/* The server refuses a longer outline too; disabling here just stops the student from sending one. */}
      <button type="button" className="secondary small" disabled={over} onClick={onUse}>
        Use this outline
      </button>
    </div>
  );
}

/**
 * Paste a course outline (from a web page, a document or plain text). Rich text keeps its heading levels; plain text
 * uses numbering, bullets or indent. Nothing is used until the student confirms the parsed modules and topics.
 */
export function OutlinePaste({ onConfirm }: { onConfirm: (outline: Outline | null) => void }) {
  const id = useId();
  const [text, setText] = useState("");
  const [html, setHtml] = useState<string | undefined>(undefined);
  const [confirmed, setConfirmed] = useState(false);
  const outline = parseOutline({ html, text });

  const paste = (e: ClipboardEvent<HTMLTextAreaElement>): void => {
    const plain = e.clipboardData.getData("text/plain");
    const rich = e.clipboardData.getData("text/html");
    // Without rich text the browser's own paste is fine; with it, the text box would lose the heading levels.
    if (rich === "") return;
    e.preventDefault();
    setText(plain);
    setHtml(rich);
    setConfirmed(false);
    onConfirm(null);
  };

  return (
    <section className="outline-paste" aria-labelledby={`${id}-label`}>
      <label id={`${id}-label`} htmlFor={`${id}-box`}>
        Paste a course outline (optional)
      </label>
      <p id={`${id}-hint`} className="help">
        Press Ctrl+V (Cmd+V on a Mac) in the box. Headings, numbered lines and bullets become modules and topics.
      </p>
      <textarea
        id={`${id}-box`}
        rows={5}
        value={text}
        aria-describedby={`${id}-hint ${id}-status`}
        onPaste={paste}
        onChange={(e) => {
          setText(e.target.value);
          // Typing changes the text, so the pasted rich text no longer describes it.
          setHtml(undefined);
          setConfirmed(false);
          // The confirmed outline described the old text; the form must not send it for the new text.
          onConfirm(null);
        }}
      />
      <p id={`${id}-status`} role="status" aria-live="polite" className="help">
        {text.trim() === "" ? "" : confirmed ? "Outline confirmed." : outlineSummary(outline)}
      </p>
      {outline.modules.length > 0 && !confirmed && (
        <OutlineReview
          outline={outline}
          onUse={() => {
            setConfirmed(true);
            onConfirm(outline);
          }}
        />
      )}
    </section>
  );
}
