import type { CompareRule, Question } from "./curriculum";
import type { MathChecker, StepResult, StepVerdict } from "./answer-grading";

/** Limits on the student's working (T-010). The text is untrusted, so these are enforced before anything is sent to the sandbox. */
export const WORKING_LIMITS = { maxLines: 30, maxLineChars: 200, maxChars: 4000 } as const;

export interface WorkingStep {
  line: number;
  text: string;
  verdict: StepVerdict;
  from?: number;
}

/** What is stored on the attempt: the (capped) working text and a verdict for each line. */
export interface WorkingRecord {
  text: string;
  steps: WorkingStep[];
}

/** One step per line; blank lines are dropped, and anything past the caps is ignored. */
export function splitWorking(text: string): string[] {
  return text
    .slice(0, WORKING_LIMITS.maxChars)
    .split(/\r\n|\r|\n/)
    .map((l) => l.trim())
    .filter((l) => l !== "")
    .slice(0, WORKING_LIMITS.maxLines);
}

/**
 * Checks the working against the previous line, in one checker run. Returns null when there is no working to check.
 * A missing checker, a failing sandbox or an over-long line makes those steps `unchecked`: working is never a reason
 * to fail an attempt.
 */
export async function gradeWorking(
  question: Question,
  response: string,
  workingText: string,
  checker: MathChecker | null | undefined,
): Promise<WorkingRecord | null> {
  const lines = splitWorking(workingText);
  if (lines.length === 0) return null;
  const unchecked = (): StepResult[] => lines.map((_, i) => ({ line: i + 1, verdict: "unchecked" as const }));
  let results: StepResult[] = unchecked();
  const rule: CompareRule | undefined = question.grading;
  if (checker?.checkWorking !== undefined && question.expected_answer !== undefined) {
    // An over-long line is sent as blank, which the checker leaves unchecked.
    const sendable = lines.map((l) => (l.length > WORKING_LIMITS.maxLineChars ? "" : l));
    try {
      const got = await checker.checkWorking({
        lines: sendable,
        finalAnswer: response,
        expected: question.expected_answer,
        ...(rule !== undefined && { rule }),
      });
      if (got.length === lines.length) results = got;
    } catch {
      // Sandbox down or timed out: every step stays unchecked.
    }
  }
  return {
    text: lines.join("\n"),
    steps: lines.map((text, i) => {
      const r = results[i];
      return {
        line: i + 1,
        text: text.slice(0, WORKING_LIMITS.maxLineChars),
        verdict: r?.verdict ?? "unchecked",
        ...(r?.from !== undefined && { from: r.from }),
      };
    }),
  };
}

/** The first step that does not follow, or null. */
export function firstInvalidStep(working: WorkingRecord | null): WorkingStep | null {
  return working?.steps.find((s) => s.verdict === "invalid") ?? null;
}

/** "Line 3 doesn't follow from line 2." */
export function invalidStepNote(step: WorkingStep): string {
  return `Line ${String(step.line)} doesn't follow from line ${String(step.from ?? step.line - 1)}.`;
}
