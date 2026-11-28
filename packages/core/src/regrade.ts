import { computeMastery, type MasteryAttempt, type MasteryEvent, type MasteryState } from "./mastery";

export interface MasteryReplay {
  state: MasteryState;
  rule: string;
  evidence: string[];
}

/** Rebuilds mastery by applying the normal incremental rule to each chronological evidence prefix. */
export function replayMastery(attempts: readonly MasteryAttempt[], taught: boolean): MasteryReplay {
  const ordered = [...attempts].sort((a, b) => a.created_at.localeCompare(b.created_at) || a.id.localeCompare(b.id));
  let state: MasteryState = "UNKNOWN";
  let rule = "unknown.no_evidence";
  let evidence: string[] = [];
  for (let i = 0; i < ordered.length; i++) {
    // Live assignment Help stores the hint-5 answer but intentionally does not apply mastery in that transaction.
    if (ordered[i]?.mode === "assignment_help") continue;
    const prefix = ordered.slice(0, i + 1);
    const result = computeMastery({ concept_id: "replay", current_state: state, taught: taught || state !== "UNKNOWN", attempts: prefix });
    if (result.event !== null) {
      state = result.state;
      rule = result.event.rule;
      evidence = result.event.evidence_attempt_ids;
    }
  }
  if (state === "UNKNOWN" && taught) {
    const result = computeMastery({ concept_id: "replay", current_state: state, taught: true, attempts: ordered });
    if (result.event !== null) {
      state = result.state;
      rule = result.event.rule;
      evidence = result.event.evidence_attempt_ids;
    }
  }
  return { state, rule, evidence };
}

export function correctionEvent(
  current: MasteryState,
  replayed: MasteryReplay,
  reason: "key_corrected" | "question_retired",
  changedAttemptIds: readonly string[],
): MasteryEvent | null {
  if (current === replayed.state) return null;
  return {
    from_state: current,
    to_state: replayed.state,
    rule: `regrade.${reason}`,
    evidence_attempt_ids: [...new Set(changedAttemptIds)],
  };
}
