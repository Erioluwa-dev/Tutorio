"use client";

import { useRef, type ReactNode } from "react";

/** The session's overflow menu. A disclosure, so it works without script; Escape closes it and returns focus to its button. */
export function SessionMenu({ children }: { children: ReactNode }) {
  const ref = useRef<HTMLDetailsElement>(null);
  return (
    <details
      ref={ref}
      className="menu no-print"
      onKeyDown={(e) => {
        const el = ref.current;
        if (e.key !== "Escape" || el === null || !el.open) return;
        el.open = false;
        el.querySelector("summary")?.focus();
      }}
    >
      <summary className="icon-btn" aria-label="Session options">
        <span aria-hidden="true">⋯</span>
      </summary>
      <div className="menu-items">{children}</div>
    </details>
  );
}
