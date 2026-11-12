import type { DailyGoal, Milestone, Streak } from "@tutorio/core";
import { strengthLabel } from "@tutorio/core";
import type { CSSProperties } from "react";

/** Days in a row with a solo correct answer. Says what keeps it, so the streak always points at learning, not logging in. */
export function StreakStat({ streak }: { streak: Streak }) {
  const note = streak.atRisk
    ? "Answer one question on your own today to keep it"
    : streak.activeToday
      ? "Kept today"
      : streak.longest > 0
        ? `Best: ${String(streak.longest)} days`
        : "One solo correct answer starts it";
  return (
    <li className={streak.current > 0 ? "stat streak" : "stat streak cold"}>
      <span className="num">{streak.current}</span>
      <span className="label">
        day{streak.current === 1 ? "" : "s"} in a row · {note}
      </span>
    </li>
  );
}

export function GoalStat({ goal }: { goal: DailyGoal }) {
  const pct = goal.target === 0 ? 100 : Math.min(100, Math.round((goal.done / goal.target) * 100));
  return (
    <li className="stat">
      <div className="goal">
        <span className="goal-ring" style={{ "--pct": String(pct) } as CSSProperties} aria-hidden="true" />
        <span>
          <span className="num">
            {Math.min(goal.done, goal.target)}/{goal.target}
          </span>
          <span className="label"> {goal.met ? "Today's goal met" : "solo answers today"}</span>
        </span>
      </div>
    </li>
  );
}

/** Strength is a number, a word and a bar, so it reads without colour or the bar. */
export function StrengthMeter({ value, label }: { value: number; label: string }) {
  const word = strengthLabel(value);
  return (
    <div className="strength">
      <div className="strength-head">
        <span>{label}</span>
        <span>
          <strong>{word}</strong> <span className="muted">{value}%</span>
        </span>
      </div>
      <div className="meter" role="meter" aria-label={`${label} strength`} aria-valuemin={0} aria-valuemax={100} aria-valuenow={value} aria-valuetext={`${word}, ${String(value)}%`}>
        <span style={{ width: `${String(value)}%` }} />
      </div>
    </div>
  );
}

/** Earned milestones, then the closest locked ones with how near they are. */
export function Milestones({ milestones, lockedToShow = 3 }: { milestones: readonly Milestone[]; lockedToShow?: number }) {
  const earned = milestones.filter((m) => m.earned);
  const next = milestones.filter((m) => !m.earned).slice(0, lockedToShow);
  return (
    <ul className="milestones">
      {earned.map((m) => (
        <li key={m.id} className="milestone earned" title={m.description}>
          <span aria-hidden="true">★</span> {m.label}
        </li>
      ))}
      {next.map((m) => (
        <li key={m.id} className="milestone locked" title={m.description}>
          <span aria-hidden="true">☆</span> {m.label}
          {m.progress !== null && <span className="muted"> · {m.progress}</span>}
          <span className="sr-only"> (not yet earned)</span>
        </li>
      ))}
    </ul>
  );
}
