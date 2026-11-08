import type { AttemptOutcome } from "./mastery";

/**
 * Deterministic flags for questions whose outcomes look wrong (Q-003). A question that strong students keep
 * failing is more likely to have a wrong key or an ambiguous prompt than to be hard, so it goes to a person.
 * Flags only queue a review; they never change a key, a grade or a mastery state.
 */
export interface FlagAttempt {
  userId: string;
  questionId: string;
  conceptId: string;
  outcome: AttemptOutcome;
  maxHintLevel: number;
  /** "I don't know" is an honest gap, not evidence about the question, so it is left out of every rate. */
  dontKnow: boolean;
}

export interface FlagRules {
  /** A question needs at least this many counted attempts, from at least `minStudents` students, to be judged. */
  minAttempts: number;
  minStudents: number;
  /** A student is "strong" on a concept when, across their OTHER questions in it, they answered at least this many ... */
  strongMinOthers: number;
  /** ... and at least this share of those correctly without more than a nudge. */
  strongMinRate: number;
  /** Strong-student attempts on the question needed before a failure rate is trusted. */
  minStrongAttempts: number;
  /** Flag when strong students fail at least this share of the time ... */
  strongFailRate: number;
  /** ... and that is at least this far above how strong students fail the concept's other questions. */
  strongFailMargin: number;
}

export const FLAG_RULES: FlagRules = {
  minAttempts: 8,
  minStudents: 5,
  strongMinOthers: 3,
  strongMinRate: 0.75,
  minStrongAttempts: 4,
  strongFailRate: 0.5,
  strongFailMargin: 0.3,
};

export type FlagReason = "strong_students_failing" | "nobody_passes";

export interface QuestionFlag {
  questionId: string;
  reason: FlagReason;
  attempts: number;
  students: number;
  strongAttempts: number;
  /** Strong students' failure rate on this question (0 to 1). */
  strongFailRate: number;
  /** Strong students' failure rate on the concept's other questions. */
  baselineFailRate: number;
  /** One line for the reviewer. */
  detail: string;
}

const counted = (a: FlagAttempt): boolean => a.outcome !== "insufficient_evidence" && !a.dontKnow;
const gotSomewhere = (a: FlagAttempt): boolean => a.outcome === "correct" || a.outcome === "partially_correct";
const missed = (a: FlagAttempt): boolean => a.outcome === "incorrect";
const unaided = (a: FlagAttempt): boolean => a.outcome === "correct" && a.maxHintLevel <= 1;
const pct = (x: number): string => `${String(Math.round(x * 100))}%`;

function groupBy<T>(items: readonly T[], key: (t: T) => string): Map<string, T[]> {
  const out = new Map<string, T[]>();
  for (const item of items) {
    const k = key(item);
    const list = out.get(k);
    if (list === undefined) out.set(k, [item]);
    else list.push(item);
  }
  return out;
}

/** Flags in a stable order (question id, then reason). */
export function flagQuestions(all: readonly FlagAttempt[], rules: FlagRules = FLAG_RULES): QuestionFlag[] {
  const attempts = all.filter(counted);
  const byUserConcept = groupBy(attempts, (a) => `${a.userId}|${a.conceptId}`);
  const byQuestion = groupBy(attempts, (a) => a.questionId);
  const flags: QuestionFlag[] = [];

  /** Strong on the concept judged only by the student's other questions, so the question cannot vouch for itself. */
  const isStrong = (a: FlagAttempt): boolean => {
    const others = (byUserConcept.get(`${a.userId}|${a.conceptId}`) ?? []).filter((x) => x.questionId !== a.questionId);
    return others.length >= rules.strongMinOthers && others.filter(unaided).length / others.length >= rules.strongMinRate;
  };

  for (const [questionId, list] of [...byQuestion.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
    const students = new Set(list.map((a) => a.userId)).size;
    if (list.length < rules.minAttempts || students < rules.minStudents) continue;

    if (!list.some(gotSomewhere)) {
      flags.push({
        questionId,
        reason: "nobody_passes",
        attempts: list.length,
        students,
        strongAttempts: 0,
        strongFailRate: 0,
        baselineFailRate: 0,
        detail: `${String(students)} students made ${String(list.length)} attempts and none was correct.`,
      });
    }

    const strong = list.filter(isStrong);
    if (strong.length < rules.minStrongAttempts) continue;
    const failRate = strong.filter(missed).length / strong.length;
    // How the same strong students do on the concept's other questions: the question's own normal.
    const conceptId = list[0]?.conceptId ?? "";
    const strongUsers = new Set(strong.map((a) => a.userId));
    const elsewhere = attempts.filter((a) => a.conceptId === conceptId && a.questionId !== questionId && strongUsers.has(a.userId));
    const baseline = elsewhere.length === 0 ? 0 : elsewhere.filter(missed).length / elsewhere.length;
    if (failRate >= rules.strongFailRate && failRate - baseline >= rules.strongFailMargin) {
      flags.push({
        questionId,
        reason: "strong_students_failing",
        attempts: list.length,
        students,
        strongAttempts: strong.length,
        strongFailRate: failRate,
        baselineFailRate: baseline,
        detail: `Strong students got it wrong ${pct(failRate)} of the time (${String(strong.length)} attempts), against ${pct(baseline)} on the concept's other questions.`,
      });
    }
  }
  return flags;
}
