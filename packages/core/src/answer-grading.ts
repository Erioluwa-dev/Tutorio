import type { CodeFiles, CodeLanguage, CompareRule, Question } from "./curriculum";
import { gradeDeterministic } from "./grading";

/**
 * Result of running one program in the sandbox; structurally the same as the learning package's `RunResult`.
 * `diagnostics` (C only) are the compiler's first few errors, already stripped of file paths for the student.
 */
export type ExecutionResult =
  | { ok: true; stdout: string; exitCode?: number; warnings?: string[]; files?: Record<string, string> }
  | { ok: false; error: string; diagnostics?: string[] };

/** One program to run. A bare string is Python source (the original, and still the default, form). */
export interface ProgramSpec {
  language: CodeLanguage;
  source: string;
  /** Text for the program's standard input. */
  stdin?: string;
  /** Files visible to the program in its in-memory file system. */
  files?: CodeFiles;
}
export type Program = string | ProgramSpec;

/** Runs student code in isolation. Injected, so hosts without a sandbox can do without it. */
export interface CodeExecutor {
  run(programs: readonly Program[]): Promise<ExecutionResult[]>;
}

/** `equivalent_wrong_form`: the right value, but not in the form the rule asks for (T-010). */
export type MathVerdict = "equivalent" | "equivalent_wrong_form" | "not_equivalent" | "unparseable";

/** Verdict on one line of the student's working. `unchecked` is neutral: the line could not be judged. */
export type StepVerdict = "valid" | "invalid" | "unchecked";

export interface StepResult {
  /** 1-based line number among the lines the student wrote. */
  line: number;
  verdict: StepVerdict;
  /** The earlier line this one was compared with (1-based), when it was compared. */
  from?: number;
}

/**
 * Decides whether two maths answers (expressions, equations or answer sets, optionally with a unit) are equal, and
 * checks working. Deterministic; never an LLM. `rule.accepted_answers` are further valid keys.
 */
export interface MathChecker {
  check(input: { expected: string; response: string; rule?: CompareRule }): Promise<MathVerdict>;
  /**
   * Checks each line against the previous one in a single run. Returns one result per input line, in order.
   * `finalAnswer` is the student's final answer: a line that is just that answer is allowed when it is correct.
   */
  checkWorking?(input: { lines: readonly string[]; finalAnswer: string; expected: string; rule?: CompareRule }): Promise<StepResult[]>;
}

export interface GradingDeps {
  mathChecker?: MathChecker | null;
  codeExecutor?: CodeExecutor | null;
}

export type AnswerGrade =
  | {
      kind: "graded";
      outcome: "correct" | "partially_correct" | "incorrect" | "insufficient_evidence";
      note?: string;
      /** What was right, for a partial result. */
      right?: string;
      /** The value is right and only its form is not (T-010). */
      wrongForm?: true;
    }
  | { kind: "needs_llm" };

/** The friendly note for a right value in the wrong form. */
export function wrongFormNote(rule: CompareRule | undefined): string {
  switch (rule?.form) {
    case "simplified":
      return "Your value is right. The question asks for it fully simplified.";
    case "expanded":
      return "Your value is right. The question asks for the expanded form, with the brackets multiplied out.";
    case "factored":
      return "Your value is right. The question asks for the factored form.";
    case "exact":
      return "Your value is right. The question asks for an exact answer (a fraction or surd), not a decimal.";
    case "decimal":
      if (rule.dp !== undefined) return `Your value is right. The question asks for a decimal to ${String(rule.dp)} decimal place${rule.dp === 1 ? "" : "s"}.`;
      if (rule.sigfigs !== undefined) return `Your value is right. The question asks for a decimal to ${String(rule.sigfigs)} significant figure${rule.sigfigs === 1 ? "" : "s"}.`;
      return "Your value is right. The question asks for a decimal answer.";
    default:
      return "Your value is right, but it is not written in the form the question asks for.";
  }
}

const sameText = (a: string, b: string): boolean => a.trim().replace(/\s+/g, " ").toLowerCase() === b.trim().replace(/\s+/g, " ").toLowerCase();

export const CODE_MESSAGES = {
  wrongOutput: "Your program ran, but what it printed is not what the question asks for.",
  error: "Your program stopped with an error before it could finish. Check it for typos and unmatched brackets or quotes, then try again.",
  timeout: "Your program took too long to finish. Check for a loop that never ends.",
  unavailable: "We can't run code right now, so this answer won't count toward your progress. Try another question.",
  /** Shown instead of `error` when a C program failed to compile; the compiler's own first errors follow. */
  compileError: "Your program didn't compile, so it didn't run. Reading compiler messages is a skill worth practising. The compiler said:",
} as const;

/** The sandbox reports a C program that failed to compile with this message; `diagnostics` carries the compiler's errors. */
export const SANDBOX_COMPILE_ERROR = "compile error";

/**
 * The note for a compile failure: a friendly summary, then the compiler's first few errors (already path-free) in a
 * fenced block, which the feedback screen shows in monospace with the lines kept apart.
 */
export function compileErrorNote(diagnostics: readonly string[] | undefined): string {
  if (diagnostics === undefined || diagnostics.length === 0) return CODE_MESSAGES.error;
  return [CODE_MESSAGES.compileError, "```", ...diagnostics, "```"].join("\n");
}

/** The sandbox reports a started program that was killed (timeout, crash, output cap) with this exact message. */
export const SANDBOX_TIMEOUT_ERROR = "timed out or crashed";

/** The sandbox reports its own failure to start (Pyodide load timeout, child crash before running) with this exact message. */
export const SANDBOX_UNAVAILABLE_ERROR = "sandbox unavailable";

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
    // The sandbox failing to start is not evidence about the student's program.
    if (result.error === SANDBOX_UNAVAILABLE_ERROR) return gradeCodeResult("", undefined);
    const note =
      result.error === SANDBOX_TIMEOUT_ERROR ? CODE_MESSAGES.timeout : result.error === SANDBOX_COMPILE_ERROR ? compileErrorNote(result.diagnostics) : CODE_MESSAGES.error;
    return { kind: "graded", outcome: "incorrect", note };
  }
  return normalizeProgramOutput(result.stdout) === normalizeProgramOutput(expected)
    ? { kind: "graded", outcome: "correct" }
    : { kind: "graded", outcome: "incorrect", note: CODE_MESSAGES.wrongOutput };
}

/** The program to run for a student's code answer: bare Python source unless the question says otherwise (E-018). */
export function programFor(question: Question, source: string): Program {
  const language = question.language ?? "python";
  if (language === "python" && question.code_input === undefined && question.code_files === undefined) return source;
  return {
    language,
    source,
    ...(question.code_input !== undefined && { stdin: question.code_input }),
    ...(question.code_files !== undefined && { files: question.code_files }),
  };
}

/** True when `response` matches `key` by the plain code-first comparison (exact text, or numbers within tolerance). */
function matchesKey(question: Question, key: string, response: string): boolean {
  const g = gradeDeterministic({ ...question, expected_answer: key }, response);
  return g.kind === "graded" && g.outcome === "correct";
}

/**
 * Deterministic grading with the optional tools. The exact-match path (against the key and every accepted answer)
 * is always the first check; the maths checker only gets a second look at an exact-value answer that failed it,
 * and any checker failure keeps the exact-match result. A question with a `form` requirement is the one exception:
 * a numeric match is not trusted on its own, because it may be the right value in the wrong form, so the checker is
 * asked unless the text matches a key exactly. Code answers need an executor; without one they are ungraded.
 */
export async function gradeAnswer(question: Question, response: string, deps: GradingDeps = {}): Promise<AnswerGrade> {
  const first = gradeDeterministic(question, response);
  if (first.kind === "needs_llm") return first;
  if (first.kind === "needs_execution") {
    const executor = deps.codeExecutor;
    if (executor === undefined || executor === null) return gradeCodeResult("", undefined);
    try {
      const [result] = await executor.run([programFor(question, response)]);
      return gradeCodeResult(question.expected_answer ?? "", result);
    } catch {
      return gradeCodeResult("", undefined);
    }
  }
  const rule = question.grading;
  const accepted = rule?.accepted_answers ?? [];
  const det: { kind: "graded"; outcome: "correct" | "incorrect" } =
    first.outcome === "incorrect" && accepted.some((k) => matchesKey(question, k, response))
      ? { kind: "graded", outcome: "correct" }
      : first;
  const checker = deps.mathChecker;
  const isMaths = question.answer_type === "exact_value" && question.expected_answer !== undefined && rule?.formula !== true && question.language !== "sql";
  if (!isMaths || checker === undefined || checker === null || question.expected_answer === undefined) return det;
  const formStrict = rule?.form !== undefined && rule.form !== "any";
  const keys = [question.expected_answer, ...accepted];
  const needsCheck = det.outcome === "incorrect" || (formStrict && !keys.some((k) => sameText(k, response)));
  if (!needsCheck) return det;
  try {
    const verdict = await checker.check({ expected: question.expected_answer, response, ...(rule !== undefined && { rule }) });
    if (verdict === "equivalent") return { kind: "graded", outcome: "correct" };
    if (verdict === "equivalent_wrong_form") {
      return { kind: "graded", outcome: "partially_correct", right: "Your value is right.", note: wrongFormNote(rule), wrongForm: true };
    }
  } catch {
    // Keep the exact-match result.
  }
  return det;
}
