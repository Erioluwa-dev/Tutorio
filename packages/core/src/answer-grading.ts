import type { CompareRule, Question } from "./curriculum";
import { gradeDeterministic } from "./grading";

/** Result of running one program in the sandbox; structurally the same as the learning package's `RunResult`. */
export type ExecutionResult = { ok: true; stdout: string } | { ok: false; error: string };

/** Runs student code in isolation. Injected, so hosts without a sandbox can do without it. */
export interface CodeExecutor {
  run(programs: readonly string[]): Promise<ExecutionResult[]>;
}

export type MathVerdict = "equivalent" | "not_equivalent" | "unparseable";

/** Decides whether two maths expressions (optionally with a unit) are equal. Deterministic; never an LLM. */
export interface MathChecker {
  check(input: { expected: string; response: string; rule?: CompareRule }): Promise<MathVerdict>;
}

export interface GradingDeps {
  mathChecker?: MathChecker | null;
  codeExecutor?: CodeExecutor | null;
}

export type AnswerGrade =
  | { kind: "graded"; outcome: "correct" | "incorrect" | "insufficient_evidence"; note?: string }
  | { kind: "needs_llm" };

export const CODE_MESSAGES = {
  wrongOutput: "Your program ran, but what it printed is not what the question asks for.",
  error: "Your program stopped with an error before it could finish. Check it for typos and unmatched brackets or quotes, then try again.",
  timeout: "Your program took too long to finish. Check for a loop that never ends.",
  unavailable: "We can't run code right now, so this answer won't count toward your progress. Try another question.",
} as const;

/** The sandbox reports a killed run (timeout, crash, output cap) with this exact message. */
export const SANDBOX_TIMEOUT_ERROR = "timed out or crashed";

/** Trailing spaces and trailing blank lines never matter; everything else must match. */
export function normalizeProgramOutput(s: string): string {
  return s
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .map((line) => line.trimEnd())
    .join("\n")
    .trimEnd();
}

export function gradeCodeResult(expected: string, result: ExecutionResult | undefined): AnswerGrade {
  if (result === undefined) return { kind: "graded", outcome: "insufficient_evidence", note: CODE_MESSAGES.unavailable };
  if (!result.ok) {
    const note = result.error === SANDBOX_TIMEOUT_ERROR ? CODE_MESSAGES.timeout : CODE_MESSAGES.error;
    return { kind: "graded", outcome: "incorrect", note };
  }
  return normalizeProgramOutput(result.stdout) === normalizeProgramOutput(expected)
    ? { kind: "graded", outcome: "correct" }
    : { kind: "graded", outcome: "incorrect", note: CODE_MESSAGES.wrongOutput };
}

/**
 * Deterministic grading with the optional tools. The exact-match path is always the first check; the maths
 * checker only gets a second look at an exact-value answer that failed it, and any checker failure keeps the
 * exact-match result. Code answers need an executor; without one they are ungraded rather than wrong.
 */
export async function gradeAnswer(question: Question, response: string, deps: GradingDeps = {}): Promise<AnswerGrade> {
  const det = gradeDeterministic(question, response);
  if (det.kind === "needs_llm") return det;
  if (det.kind === "needs_execution") {
    const executor = deps.codeExecutor;
    if (executor === undefined || executor === null) return gradeCodeResult("", undefined);
    try {
      const [result] = await executor.run([response]);
      return gradeCodeResult(question.expected_answer ?? "", result);
    } catch {
      return gradeCodeResult("", undefined);
    }
  }
  const checker = deps.mathChecker;
  if (
    det.outcome === "incorrect" &&
    question.answer_type === "exact_value" &&
    question.expected_answer !== undefined &&
    question.grading?.formula !== true &&
    checker !== undefined &&
    checker !== null
  ) {
    try {
      const verdict = await checker.check({
        expected: question.expected_answer,
        response,
        ...(question.grading !== undefined && { rule: question.grading }),
      });
      if (verdict === "equivalent") return { kind: "graded", outcome: "correct" };
    } catch {
      // Keep the exact-match result.
    }
  }
  return det;
}
