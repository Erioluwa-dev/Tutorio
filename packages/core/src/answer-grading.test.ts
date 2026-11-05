import { describe, expect, test } from "bun:test";
import { CODE_MESSAGES, gradeAnswer, normalizeProgramOutput, type CodeExecutor, type MathChecker, type MathVerdict } from "./answer-grading";
import type { Question } from "./curriculum";

const exact: Question = {
  id: "q", concept_ids: ["c"], variant_group: "g", difficulty: 1, answer_type: "exact_value",
  prompt: "p", expected_answer: "2x+2", is_transfer: false, source: "authored",
};
const code: Question = { ...exact, answer_type: "code", expected_answer: "1\n2\n3" };

function checker(verdict: MathVerdict): MathChecker & { calls: number } {
  const c = {
    calls: 0,
    check: (): Promise<MathVerdict> => {
      c.calls += 1;
      return Promise.resolve(verdict);
    },
  };
  return c;
}

describe("gradeAnswer: maths checker", () => {
  test("exact match wins without consulting the checker", async () => {
    const c = checker("not_equivalent");
    expect(await gradeAnswer(exact, "2x+2", { mathChecker: c })).toEqual({ kind: "graded", outcome: "correct" });
    expect(c.calls).toBe(0);
  });

  test("an equivalent form is correct, a different one stays incorrect", async () => {
    expect(await gradeAnswer(exact, "2(x+1)", { mathChecker: checker("equivalent") })).toEqual({ kind: "graded", outcome: "correct" });
    expect(await gradeAnswer(exact, "2x+3", { mathChecker: checker("not_equivalent") })).toEqual({ kind: "graded", outcome: "incorrect" });
    expect(await gradeAnswer(exact, "(((", { mathChecker: checker("unparseable") })).toEqual({ kind: "graded", outcome: "incorrect" });
  });

  test("a throwing or missing checker keeps the exact-match result", async () => {
    const boom: MathChecker = { check: () => Promise.reject(new Error("sandbox down")) };
    expect(await gradeAnswer(exact, "2(x+1)", { mathChecker: boom })).toEqual({ kind: "graded", outcome: "incorrect" });
    expect(await gradeAnswer(exact, "2(x+1)")).toEqual({ kind: "graded", outcome: "incorrect" });
    expect(await gradeAnswer(exact, "2(x+1)", { mathChecker: null })).toEqual({ kind: "graded", outcome: "incorrect" });
  });

  test("formula answers and other types never reach the checker", async () => {
    const c = checker("equivalent");
    await gradeAnswer({ ...exact, grading: { formula: true } }, "x", { mathChecker: c });
    await gradeAnswer({ ...exact, answer_type: "multiple_choice" }, "x", { mathChecker: c });
    expect(c.calls).toBe(0);
  });

  test("free text still needs the LLM", async () => {
    expect(await gradeAnswer({ ...exact, answer_type: "free_text" }, "x")).toEqual({ kind: "needs_llm" });
  });
});

describe("gradeAnswer: code", () => {
  const runs = (result: Awaited<ReturnType<CodeExecutor["run"]>>[number]): CodeExecutor => ({ run: () => Promise.resolve([result]) });
  const unavailable = { kind: "graded", outcome: "insufficient_evidence", note: CODE_MESSAGES.unavailable };

  test("output is compared after normalising trailing whitespace and newlines", async () => {
    expect(normalizeProgramOutput("1  \r\n2\n3\n\n")).toBe("1\n2\n3");
    expect(await gradeAnswer(code, "p", { codeExecutor: runs({ ok: true, stdout: "1 \n2\n3\n\n" }) })).toEqual({ kind: "graded", outcome: "correct" });
  });

  test("wrong output is incorrect with a friendly note", async () => {
    expect(await gradeAnswer(code, "p", { codeExecutor: runs({ ok: true, stdout: "1\n2" }) })).toEqual({
      kind: "graded", outcome: "incorrect", note: CODE_MESSAGES.wrongOutput,
    });
  });

  test("errors and timeouts are incorrect and never show the raw error", async () => {
    const err = await gradeAnswer(code, "p", { codeExecutor: runs({ ok: false, error: "NameError: name 'secret' is not defined" }) });
    expect(err).toEqual({ kind: "graded", outcome: "incorrect", note: CODE_MESSAGES.error });
    const slow = await gradeAnswer(code, "p", { codeExecutor: runs({ ok: false, error: "timed out or crashed" }) });
    expect(slow).toEqual({ kind: "graded", outcome: "incorrect", note: CODE_MESSAGES.timeout });
  });

  test("no executor, or one that throws, leaves the answer ungraded rather than wrong", async () => {
    expect(await gradeAnswer(code, "p")).toEqual(unavailable as never);
    expect(await gradeAnswer(code, "p", { codeExecutor: { run: () => Promise.reject(new Error("x")) } })).toEqual(unavailable as never);
    expect(await gradeAnswer(code, "p", { codeExecutor: { run: () => Promise.resolve([]) } })).toEqual(unavailable as never);
  });
});
