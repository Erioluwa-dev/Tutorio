import type { MasteryState } from "./mastery";
import { daysUntilExam } from "./semester-plan";

export interface ReadinessConcept {
  conceptId: string;
  name: string;
  /** Past-paper weight from the module blueprint (mark share blended with the syllabus prior). */
  weight: number;
  /** Mastery state; it already counts only verified evidence. */
  state: MasteryState;
}

export interface ReadinessInput {
  examAt: Date | null;
  concepts: readonly ReadinessConcept[];
}

export interface ReadinessBoost {
  conceptId: string;
  name: string;
  /** Percentage points gained by moving this concept up one state. */
  gain: number;
}

export type ExamReadiness =
  | { status: "no_exam" }
  | { status: "exam_passed" }
  | { status: "ready"; percent: number; daysLeft: number; boost: ReadinessBoost | null };

const SCORE: Record<MasteryState, number> = {
  UNKNOWN: 0,
  INTRODUCED: 0,
  REGRESSED: 0,
  DEVELOPING: 0.5,
  PROFICIENT: 0.8,
  MASTERED: 1,
};

/** The next state that scores higher: anything not yet DEVELOPING moves to DEVELOPING. */
const NEXT_SCORE: Record<MasteryState, number> = {
  UNKNOWN: SCORE.DEVELOPING,
  INTRODUCED: SCORE.DEVELOPING,
  REGRESSED: SCORE.DEVELOPING,
  DEVELOPING: SCORE.PROFICIENT,
  PROFICIENT: SCORE.MASTERED,
  MASTERED: SCORE.MASTERED,
};

/**
 * Readiness for a module's confirmed exam: mastery scored per state and weighted by past-paper weight
 * (equal weights when the module has none). Days left only decide whether a score is shown.
 */
export function examReadiness(input: ReadinessInput, now: Date): ExamReadiness {
  if (input.examAt === null) return { status: "no_exam" };
  const daysLeft = daysUntilExam(input.examAt, now);
  if (daysLeft < 0) return { status: "exam_passed" };

  const totalWeight = input.concepts.reduce((sum, concept) => sum + Math.max(0, concept.weight), 0);
  const share = (concept: ReadinessConcept): number =>
    totalWeight > 0 ? Math.max(0, concept.weight) / totalWeight : 1 / input.concepts.length;

  let ready = 0;
  let boost: ReadinessBoost | null = null;
  let bestGain = 0;
  for (const concept of input.concepts) {
    const part = share(concept);
    ready += part * SCORE[concept.state];
    const gain = part * (NEXT_SCORE[concept.state] - SCORE[concept.state]);
    if (gain > bestGain + 1e-9) {
      bestGain = gain;
      boost = { conceptId: concept.conceptId, name: concept.name, gain: Math.round(gain * 100) };
    }
  }
  return { status: "ready", percent: Math.round(ready * 100), daysLeft, boost };
}

/** "You're 62% ready for MTH101", or null when there is no upcoming confirmed exam. */
export function readinessLine(code: string, readiness: ExamReadiness): string | null {
  return readiness.status === "ready" ? `You're ${String(readiness.percent)}% ready for ${code}` : null;
}
