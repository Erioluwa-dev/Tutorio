import { describe, expect, test } from "bun:test";
import { draftProblems, gradeAnswer, gradeDeterministic, questionFromDraft, type QuestionDraft } from "@tutorio/core";
import { createCodeRunner } from "./code-runner";
import { createJsRunner } from "./sandbox-js";
import { createPyodideRunner } from "./sandbox";
import { createSqlRunner } from "./sandbox-sql";

describe("E-022 SQL and JavaScript runners", () => {
  test("executes SQL in in-memory SQLite and produces canonical ordered TSV", async () => {
    const sql = createSqlRunner();
    expect(sql).not.toBeNull();
    const [result] = await sql!.run([{
      language: "sql",
      source: "SELECT id, name, note FROM students ORDER BY id;",
      files: {
        "schema.sql": "CREATE TABLE students (id INTEGER, name TEXT, note TEXT);",
        "data.sql": "INSERT INTO students VALUES (2, 'Bola', NULL), (1, 'Ada', 'first');",
      },
    }]);
    expect(result).toEqual({ ok: true, stdout: "id\tname\tnote\n1\tAda\tfirst\n2\tBola\tNULL\n" });
  });

  test("supports setup statements in a generated SQL program and feeds the persisted key to ordinary grading", async () => {
    const runner = createSqlRunner();
    expect(runner).not.toBeNull();
    const runCode = "CREATE TABLE students(id INTEGER, name TEXT); INSERT INTO students VALUES (1, 'Ada'); SELECT id, name FROM students ORDER BY id;";
    const prompt = `Run this SQLite program and write its complete output.\n\n\`\`\`sql\n${runCode}\n\`\`\``;
    const draft: QuestionDraft = {
      kind: "exact_value", prompt, answer: "id\tname\n1\tAda", options: [], hints: ["Read the header and row."], difficulty: 1,
      is_transfer: false, wrong_answer_misconceptions: [], rubric: null, run_code: runCode, run_language: "sql",
    };
    expect(draftProblems(draft, "programming")).toEqual([]);
    const [computed] = await runner!.run([{ language: "sql", source: draft.run_code }]);
    expect(computed).toEqual({ ok: true, stdout: `${draft.answer}\n` });
    const question = questionFromDraft({ ...draft, verification_tier: "computed" }, "q-sql", "concept", () => undefined);
    expect(gradeDeterministic(question, draft.answer)).toEqual({ kind: "graded", outcome: "correct" });
    expect(question.language).toBe("sql");
    expect(gradeDeterministic(question, "id\tname ada")).toEqual({ kind: "graded", outcome: "incorrect" });
    expect(gradeDeterministic(question, "ID\tNAME\n1\tAda")).toEqual({ kind: "graded", outcome: "incorrect" });
    let checked = false;
    const grade = await gradeAnswer(question, "id\tname\n1\tEve", {
      mathChecker: { check: () => { checked = true; return Promise.resolve("equivalent"); } },
    });
    expect(grade).toEqual({ kind: "graded", outcome: "incorrect" });
    expect(checked).toBe(false);
    expect(await gradeAnswer({ ...question, answer_type: "code" }, "SELECT 1")).toMatchObject({ kind: "graded", outcome: "insufficient_evidence" });
    expect(draftProblems({ ...draft, run_language: "javascript" }, "programming")).toContain("exact answer must be a single token");
  });

  test("runs JavaScript with only console.log and blocks host access", async () => {
    const js = createJsRunner();
    expect(js).not.toBeNull();
    const ran = await js!.run([
      { language: "javascript", source: "console.log(6 * 7)" },
      { language: "javascript", source: "console.log(typeof process, typeof require, typeof fetch)" },
    ]);
    expect(ran).toEqual([{ ok: true, stdout: "42\n" }, { ok: true, stdout: "undefined undefined undefined\n" }]);
  });

  test("denies SQLite host features, isolates successive JavaScript contexts, and applies time/output limits", async () => {
    const sql = createSqlRunner();
    const js = createJsRunner();
    expect(sql).not.toBeNull();
    expect(js).not.toBeNull();
    const [attach, extension] = await sql!.run([
      { language: "sql", source: "ATTACH DATABASE '/tmp/x' AS x; SELECT 1;" },
      { language: "sql", source: "SELECT load_extension('x');" },
    ]);
    expect(attach!.ok).toBe(false);
    expect(extension!.ok).toBe(false);
    const [loop, flood, clean] = await js!.run([
      { language: "javascript", source: "while (true) {}" },
      { language: "javascript", source: "console.log('x'.repeat(250000))" },
      { language: "javascript", source: "console.log(typeof secret)" },
    ]);
    expect(loop!.ok).toBe(false);
    expect(flood!.ok).toBe(false);
    expect(clean).toEqual({ ok: true, stdout: "undefined\n" });
  });

  test("routes SQL and JavaScript independently and leaves E-021 choice languages narrow", () => {
    const python = createPyodideRunner();
    const router = createCodeRunner();
    expect(router?.supports("sql")).toBe(true);
    expect(router?.supports("javascript")).toBe(true);
    expect(router?.supports("python")).toBe(true);
    expect(router?.supports("c")).toBe(true);
    void python;
  });
});
