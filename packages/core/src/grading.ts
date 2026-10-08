import type { Question } from "./curriculum";

export type DeterministicGrade =
  | { kind: "graded"; outcome: "correct" | "incorrect" }
  | { kind: "needs_llm" };

const NUMERIC = /^[+-]?(\d+\.?\d*|\.\d+)(e[+-]?\d+)?$/;

function normalize(s: string): string {
  return s.trim().replace(/\s+/g, " ").toLowerCase();
}

function equivalent(a: string, b: string): boolean {
  // Strict regex rather than Number(): avoids "", "0x10", "Infinity" being treated as numbers.
  if (NUMERIC.test(a) && NUMERIC.test(b)) {
    const x = Number(a);
    const y = Number(b);
    if (Number.isFinite(x) && Number.isFinite(y)) return x === y;
  }
  return a === b;
}

export function gradeDeterministic(question: Question, response: string): DeterministicGrade {
  if (question.answer_type === "free_text") return { kind: "needs_llm" };
  // A missing expected_answer is a curriculum error; never award credit for it.
  if (question.expected_answer === undefined) return { kind: "graded", outcome: "incorrect" };
  const ok = equivalent(normalize(response), normalize(question.expected_answer));
  return { kind: "graded", outcome: ok ? "correct" : "incorrect" };
}
