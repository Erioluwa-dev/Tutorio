export const SESSION_STATUSES = [
  "CREATED",
  "DIAGNOSTIC",
  "TEACHING",
  "PRACTICE",
  "FEEDBACK",
  "RETEACH",
  "PREREQUISITE_CHECK",
  "TRANSFER",
  "MASTERY_UPDATE",
  "NEXT_ACTION",
  "COMPLETED",
  "PAUSED",
] as const;
export type SessionStatus = (typeof SESSION_STATUSES)[number];
export type ResumableStatus = Exclude<SessionStatus, "COMPLETED" | "PAUSED">;

export type GradedOutcome = "correct" | "partially_correct" | "incorrect";

export interface SessionState {
  status: SessionStatus;
  concept_id: string;
  consecutive_incorrect: number;
  paused_from: ResumableStatus | null;
  /** Set while in FEEDBACK so the next step knows which phase produced it. */
  feedback: { from: "practice" | "transfer"; outcome: GradedOutcome } | null;
  /**
   * `review` marks a spaced-review session (G-013): one question per due concept, no reteach, retry or transfer.
   * Absent for ordinary learning sessions, including every session stored before review mode existed.
   */
  mode?: "review";
}

export type SessionEvent =
  | { type: "start_diagnostic" }
  | { type: "diagnostic_complete" }
  | { type: "teaching_done" }
  | { type: "answer_submitted"; outcome: GradedOutcome }
  | { type: "feedback_acknowledged" }
  | { type: "reteach_done" }
  | { type: "prerequisite_check_done"; concept_id: string }
  | { type: "mastery_updated" }
  | { type: "next_action_chosen"; action: "teach" | "practice"; concept_id: string }
  | { type: "next_action_chosen"; action: "complete" }
  /** Review sessions only: leave the feedback screen for the next due concept. */
  | { type: "review_next"; concept_id: string }
  /** Review sessions only: skip the diagnostic and go straight to the first due question. */
  | { type: "start_review" }
  | { type: "pause" }
  | { type: "resume" };

export type TransitionResult = { ok: true; state: SessionState } | { ok: false; error: string };

export function createSession(conceptId: string, mode?: "review"): SessionState {
  return {
    status: "CREATED",
    concept_id: conceptId,
    consecutive_incorrect: 0,
    paused_from: null,
    feedback: null,
    ...(mode !== undefined && { mode }),
  };
}

const TWO_FAILURES = 2;

export function transition(s: SessionState, e: SessionEvent): TransitionResult {
  const go = (patch: Partial<SessionState>): TransitionResult => ({ ok: true, state: { ...s, ...patch } });
  const illegal = (): TransitionResult => ({ ok: false, error: `illegal event ${e.type} in state ${s.status}` });

  if (e.type === "pause") {
    if (s.status === "COMPLETED" || s.status === "PAUSED") return illegal();
    return go({ status: "PAUSED", paused_from: s.status });
  }
  if (e.type === "resume") {
    if (s.status !== "PAUSED" || s.paused_from === null) return illegal();
    return go({ status: s.paused_from, paused_from: null });
  }

  switch (s.status) {
    case "CREATED":
      if (e.type === "start_review") return s.mode === "review" ? go({ status: "PRACTICE" }) : illegal();
      return e.type === "start_diagnostic" && s.mode !== "review" ? go({ status: "DIAGNOSTIC" }) : illegal();
    case "DIAGNOSTIC":
      return e.type === "diagnostic_complete" ? go({ status: "TEACHING" }) : illegal();
    case "TEACHING":
      return e.type === "teaching_done" ? go({ status: "PRACTICE" }) : illegal();
    case "PRACTICE":
    case "TRANSFER": {
      if (e.type !== "answer_submitted") return illegal();
      // Partial answers neither extend nor reset the failure streak, mirroring the mastery rules.
      const streak =
        e.outcome === "incorrect" ? s.consecutive_incorrect + 1 : e.outcome === "correct" ? 0 : s.consecutive_incorrect;
      return go({
        status: "FEEDBACK",
        consecutive_incorrect: streak,
        feedback: { from: s.status === "PRACTICE" ? "practice" : "transfer", outcome: e.outcome },
      });
    }
    case "FEEDBACK": {
      if (s.mode === "review") {
        // A review checks recall; a miss is recorded as evidence, and the concept comes back through the schedule.
        if (e.type === "feedback_acknowledged" && s.feedback !== null) return go({ status: "MASTERY_UPDATE", feedback: null });
        if (e.type === "review_next" && s.feedback !== null) {
          return go({ status: "PRACTICE", concept_id: e.concept_id, consecutive_incorrect: 0, feedback: null });
        }
        return illegal();
      }
      if (e.type !== "feedback_acknowledged" || s.feedback === null) return illegal();
      const { from, outcome } = s.feedback;
      if (from === "transfer") return go({ status: "MASTERY_UPDATE", feedback: null });
      if (outcome === "correct") return go({ status: "TRANSFER", feedback: null });
      if (outcome === "incorrect" && s.consecutive_incorrect >= TWO_FAILURES) {
        return go({ status: "PREREQUISITE_CHECK", feedback: null });
      }
      return go({ status: "RETEACH", feedback: null });
    }
    case "RETEACH":
      return e.type === "reteach_done" ? go({ status: "PRACTICE" }) : illegal();
    case "PREREQUISITE_CHECK":
      return e.type === "prerequisite_check_done"
        ? go({ status: "TEACHING", concept_id: e.concept_id, consecutive_incorrect: 0 })
        : illegal();
    case "MASTERY_UPDATE":
      return e.type === "mastery_updated" ? go({ status: "NEXT_ACTION" }) : illegal();
    case "NEXT_ACTION": {
      if (e.type !== "next_action_chosen") return illegal();
      if (e.action === "complete") return go({ status: "COMPLETED" });
      if (s.mode === "review") return illegal();
      return go({
        status: e.action === "teach" ? "TEACHING" : "PRACTICE",
        concept_id: e.concept_id,
        consecutive_incorrect: e.concept_id === s.concept_id ? s.consecutive_incorrect : 0,
      });
    }
    case "COMPLETED":
    case "PAUSED":
      return illegal();
  }
}
