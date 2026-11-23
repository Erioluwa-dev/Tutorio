"use client";

import { useEffect, useState } from "react";

const SEEN_KEY = "tutorio-why-seen";

function seenStages(): string[] {
  try {
    const raw = localStorage.getItem(SEEN_KEY);
    const parsed: unknown = raw === null ? [] : JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((s): s is string => typeof s === "string") : [];
  } catch {
    return [];
  }
}

/**
 * "What / why / next" for the current step. Open the first time a learner meets a stage, folded after, so the
 * question moves up the screen once the reasoning is familiar. Always one click away.
 */
export function WhyThis({ stage, learning, why, next }: { stage: string; learning: string; why: string; next: string }) {
  const [open, setOpen] = useState(false);

  useEffect(() => {
    const seen = seenStages();
    if (seen.includes(stage)) return;
    setOpen(true);
    try {
      localStorage.setItem(SEEN_KEY, JSON.stringify([...seen, stage].slice(-40)));
    } catch {
      // Storage is blocked; the panel simply opens every time, which is the safe default.
    }
  }, [stage]);

  return (
    <details
      className="why"
      open={open}
      onToggle={(e) => {
        setOpen(e.currentTarget.open);
      }}
    >
      <summary>
        <span className="why-icon" aria-hidden="true">?</span>
        <span className="why-label">Why this step</span>
        <span className="why-chevron" aria-hidden="true">⌄</span>
      </summary>
      <dl>
        <div>
          <dt>Learning</dt>
          <dd>{learning}</dd>
        </div>
        <div>
          <dt>Why</dt>
          <dd>{why}</dd>
        </div>
        <div>
          <dt>Next</dt>
          <dd>{next}</dd>
        </div>
      </dl>
    </details>
  );
}
