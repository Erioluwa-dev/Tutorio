import type { MasteryState } from "@tutorio/core";

const LABELS: Record<MasteryState, { text: string; icon: string }> = {
  UNKNOWN: { text: "Not started", icon: "○" },
  INTRODUCED: { text: "Introduced", icon: "◔" },
  DEVELOPING: { text: "Developing", icon: "◑" },
  PROFICIENT: { text: "Proficient", icon: "◕" },
  MASTERED: { text: "Mastered", icon: "●" },
  REGRESSED: { text: "Needs review", icon: "▼" },
};

export function masteryLabel(state: MasteryState): string {
  return LABELS[state].text;
}

/** State is conveyed by text and a distinct symbol, never by color alone. */
export function MasteryBadge({ state }: { state: MasteryState }) {
  const { text, icon } = LABELS[state];
  return (
    <span className="badge" data-state={state}>
      <span aria-hidden="true">{icon}</span> {text}
    </span>
  );
}
