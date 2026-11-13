import type { MasteryState } from "@tutorio/core";

const RUNGS: { state: MasteryState; label: string }[] = [
  { state: "INTRODUCED", label: "Introduced" },
  { state: "DEVELOPING", label: "Developing" },
  { state: "PROFICIENT", label: "Proficient" },
  { state: "MASTERED", label: "Mastered" },
];

// A regression keeps what was shown before it visible as the rung to climb back to, rather than resetting to zero.
function rungIndex(state: MasteryState): number {
  if (state === "UNKNOWN") return -1;
  if (state === "REGRESSED") return 0;
  return RUNGS.findIndex((r) => r.state === state);
}

/** The mastery states as a ladder: reached rungs filled, the current one marked. Text carries the meaning; bars are decoration. */
export function MasteryLadder({ state }: { state: MasteryState }) {
  const at = rungIndex(state);
  return (
    <ol className="mastery-ladder" aria-label="Mastery ladder">
      {RUNGS.map((r, i) => (
        <li key={r.state} className={i <= at ? "reached" : undefined} aria-current={i === at ? "step" : undefined}>
          <span className="bar" aria-hidden="true" />
          {r.label}
          {i === at && <span className="sr-only"> (you are here)</span>}
        </li>
      ))}
    </ol>
  );
}
