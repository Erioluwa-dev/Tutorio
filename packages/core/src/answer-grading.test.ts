import { describe, expect, test } from "bun:test";
import { CODE_MESSAGES, gradeAnswer, normalizeProgramOutput, wrongFormNote, type CodeExecutor, type MathChecker, type MathVerdict } from "./answer-grading";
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

  test("a sandbox that could not start leaves the answer ungraded rather than wrong", async () => {
    expect(await gradeAnswer(code, "p", { codeExecutor: runs({ ok: false, error: "sandbox unavailable" }) })).toEqual(unavailable as never);
  });

  test("no executor, or one that throws, leaves the answer ungraded rather than wrong", async () => {
    expect(await gradeAnswer(code, "p")).toEqual(unavailable as never);
    expect(await gradeAnswer(code, "p", { codeExecutor: { run: () => Promise.reject(new Error("x")) } })).toEqual(unavailable as never);
    expect(await gradeAnswer(code, "p", { codeExecutor: { run: () => Promise.resolve([]) } })).toEqual(unavailable as never);
  });
});

describe("gradeAnswer: accepted answers and forms (T-010)", () => {
  const withRule = (grading: NonNullable<Question["grading"]>): Question => ({ ...exact, grading });
  const asked: unknown[] = [];
  const spy = (verdict: MathVerdict): MathChecker => ({
    check: (input) => {
      asked.push(input);
      return Promise.resolve(verdict);
    },
  });

  test("an accepted answer is correct on exact match without the checker", async () => {
    const c = checker("not_equivalent");
    const q = withRule({ accepted_answers: ["2(x+1)", "4"] });
    expect(await gradeAnswer(q, "2(x+1)", { mathChecker: c })).toEqual({ kind: "graded", outcome: "correct" });
    expect(await gradeAnswer(q, "4", { mathChecker: c })).toEqual({ kind: "graded", outcome: "correct" });
    expect(await gradeAnswer(q, "5", { mathChecker: c })).toEqual({ kind: "graded", outcome: "incorrect" });
    expect(c.calls).toBe(1);
  });

  test("the checker receives the whole rule, so it can try the accepted answers too", async () => {
    asked.length = 0;
    const q = withRule({ accepted_answers: ["x+x+2"], form: "expanded" });
    await gradeAnswer(q, "zzz", { mathChecker: spy("not_equivalent") });
    expect(asked).toEqual([{ expected: "2x+2", response: "zzz", rule: { accepted_answers: ["x+x+2"], form: "expanded" } }]);
  });

  test("the right value in the wrong form is partially correct with a friendly note, never incorrect", async () => {
    const forms = ["simplified", "expanded", "factored", "exact"] as const;
    for (const form of forms) {
      const got = await gradeAnswer(withRule({ form }), "2(x+1)", { mathChecker: checker("equivalent_wrong_form") });
      expect(got).toEqual({ kind: "graded", outcome: "partially_correct", right: "Your value is right.", note: wrongFormNote({ form }), wrongForm: true });
    }
    expect(wrongFormNote({ form: "expanded" })).toContain("expanded");
    expect(wrongFormNote({ form: "decimal", dp: 2 })).toContain("2 decimal places");
    expect(wrongFormNote({ form: "decimal", dp: 1 })).toContain("1 decimal place.");
    expect(wrongFormNote({ form: "decimal", sigfigs: 3 })).toContain("3 significant figures");
  });

  test("with a form requirement a numeric match is not trusted on its own", async () => {
    const q: Question = { ...exact, expected_answer: "0.5", grading: { form: "exact" } };
    // "0.50" matches 0.5 numerically, but the checker decides whether it is in the asked form.
    const got = await gradeAnswer(q, "0.50", { mathChecker: checker("equivalent_wrong_form") });
    expect(got).toMatchObject({ outcome: "partially_correct", wrongForm: true });
    // The text that equals the key is right without a trip to the checker.
    const c = checker("equivalent_wrong_form");
    expect(await gradeAnswer(q, "0.5", { mathChecker: c })).toEqual({ kind: "graded", outcome: "correct" });
    expect(c.calls).toBe(0);
    // No checker: the old behaviour.
    expect(await gradeAnswer(q, "0.50")).toEqual({ kind: "graded", outcome: "correct" });
  });

  test("a wrong-form verdict is partial even for a question with no form rule, never incorrect", async () => {
    expect(await gradeAnswer(exact, "2(x+1)", { mathChecker: checker("equivalent_wrong_form") })).toMatchObject({ outcome: "partially_correct" });
  });
});
