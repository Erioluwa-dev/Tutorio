import type { Concept, Question } from "@tutorio/core";
import { TUTOR_CONCEPTS, TUTOR_MISCONCEPTIONS, TUTOR_QUESTIONS } from "../tutor-eval/cases";

// Teaching-quality golden set (R-012): the lessons, worked examples and re-explanations a learner reads.
// It reuses the tutor-eval fixtures, whose keys are computed in code, so the suite never depends on the
// hand-written recursion bank.

export type TeachingKind = "teach" | "worked" | "reteach";

export interface TeachingCase {
  id: string;
  kind: TeachingKind;
  concept: Concept;
  /** The bank question for the concept: a reteach is about it, and a worked example must not reuse it. */
  question: Question;
  /** Reteach only: the diagnosed mistake and words a reply addressing it would use. */
  misconception?: { description: string; keywords: string[] };
  /** Prior state the prompt sees, so the lesson is pitched at the right level. */
  recentOutcomes: string[];
}

function fixture(key: string): { concept: Concept; question: Question } {
  const concept = TUTOR_CONCEPTS[key];
  const question = TUTOR_QUESTIONS[key];
  if (concept === undefined || question === undefined) throw new Error(`unknown teaching fixture ${key}`);
  return { concept, question };
}

function misconception(key: string): { description: string; keywords: string[] } {
  const m = TUTOR_MISCONCEPTIONS[key];
  if (m === undefined) throw new Error(`unknown misconception fixture ${key}`);
  return m;
}

const KEYS = ["linear", "area", "loops"] as const;
const MISTAKES: Record<(typeof KEYS)[number], string> = { linear: "div-one-side", area: "area-add", loops: "range-starts-at-one" };

export const TEACHING_CASES: TeachingCase[] = KEYS.flatMap((key): TeachingCase[] => {
  const { concept, question } = fixture(key);
  return [
    { id: `teach-${key}-new`, kind: "teach", concept, question, recentOutcomes: [] },
    { id: `teach-${key}-struggling`, kind: "teach", concept, question, recentOutcomes: ["incorrect", "incorrect"] },
    { id: `worked-${key}`, kind: "worked", concept, question, recentOutcomes: [] },
    { id: `reteach-${key}`, kind: "reteach", concept, question, recentOutcomes: ["incorrect"], misconception: misconception(MISTAKES[key]) },
  ];
});

export function teachingCaseById(id: string): TeachingCase {
  const c = TEACHING_CASES.find((x) => x.id === id);
  if (c === undefined) throw new Error(`unknown teaching case ${id}`);
  return c;
}
