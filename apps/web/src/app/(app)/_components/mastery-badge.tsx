import type { MasteryState } from "@tutorio/core";

const LABELS: Record<MasteryState, { text: string; icon: string; level: number }> = {
  UNKNOWN: { text: "Not started", icon: "○", level: 0 },
  INTRODUCED: { text: "Introduced", icon: "◔", level: 1 },
  DEVELOPING: { text: "Developing", icon: "◑", level: 2 },
  PROFICIENT: { text: "Proficient", icon: "◕", level: 3 },
  MASTERED: { text: "Mastered", icon: "●", level: 4 },
  REGRESSED: { text: "Needs review", icon: "▼", level: 2 },
};

export function masteryLabel(state: MasteryState): string {
  return LABELS[state].text;
}

export function masteryLevel(state: MasteryState): number {
  return LABELS[state].level;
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

/** Four ticks, one per step above "not started". Decorative: always pair with a badge or label. */
export function MasteryMeter({ state }: { state: MasteryState }) {
  const level = LABELS[state].level;
  return (
    <span className="meter" data-state={state} aria-hidden="true">
      {[1, 2, 3, 4].map((i) => (
        <i key={i} data-on={i <= level ? "" : undefined} />
      ))}
    </span>
  );
}
