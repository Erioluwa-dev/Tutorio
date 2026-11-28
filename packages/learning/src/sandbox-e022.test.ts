import { describe, expect, test } from "bun:test";
import { createTestDb } from "@tutorio/db/testing";
import { draftProblems, gradeAnswer, gradeDeterministic, questionFromDraft, type QuestionDraft } from "@tutorio/core";
import { createCodeRunner } from "./code-runner";
import { createJsRunner } from "./sandbox-js";
import { createSqlRunner } from "./sandbox-sql";
import { type Env } from "./env";
import { generateConceptQuestions } from "./generation";
import { agentOutput, createFakeGateway } from "./test-support";

describe("E-022 SQL and JavaScript runners", () => {
  test("executes SQL in in-memory SQLite and produces canonical ordered TSV", async () => {
    const sql = createSqlRunner();
    if (sql === null) throw new Error("Expected the sandbox runner to be installed");
    const [result] = await sql.run([{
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
    if (runner === null) throw new Error("Expected the sandbox runner to be installed");
    const runCode = "CREATE TABLE students(id INTEGER, name TEXT); INSERT INTO students VALUES (1, 'Ada'); SELECT id, name FROM students ORDER BY id;";
    const prompt = `Run this SQLite program and write its complete output.\n\n\`\`\`sql\n${runCode}\n\`\`\``;
    const draft: QuestionDraft = {
      kind: "exact_value", prompt, answer: "id\tname\n1\tAda", options: [], hints: ["Read the header and row."], difficulty: 1,
      is_transfer: false, wrong_answer_misconceptions: [], rubric: null, run_code: runCode, run_language: "sql",
    };
    expect(draftProblems(draft, "programming")).toEqual([]);
    const [computed] = await runner.run([{ language: "sql", source: draft.run_code }]);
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
    if (js === null) throw new Error("Expected the sandbox runner to be installed");
    const ran = await js.run([
      { language: "javascript", source: "console.log(6 * 7)" },
      { language: "javascript", source: "console.log(typeof process, typeof require, typeof fetch)" },
    ]);
    expect(ran).toEqual([{ ok: true, stdout: "42\n" }, { ok: true, stdout: "undefined undefined undefined\n" }]);
  });

  test("denies SQLite host features, isolates successive JavaScript contexts, and applies time/output limits", async () => {
    const sql = createSqlRunner();
    const js = createJsRunner();
    if (sql === null) throw new Error("Expected the sandbox runner to be installed");
    if (js === null) throw new Error("Expected the sandbox runner to be installed");
    const [attach, extension] = await sql.run([
      { language: "sql", source: "ATTACH DATABASE '/tmp/x' AS x; SELECT 1;" },
      { language: "sql", source: "SELECT load_extension('x');" },
    ]);
    expect(attach?.ok).toBe(false);
    expect(extension?.ok).toBe(false);
    const [loop, flood, clean] = await js.run([
      { language: "javascript", source: "while (true) {}" },
      { language: "javascript", source: "console.log('x'.repeat(250000))" },
      { language: "javascript", source: "console.log(typeof secret)" },
    ]);
    expect(loop?.ok).toBe(false);
    expect(flood?.ok).toBe(false);
    expect(clean).toEqual({ ok: true, stdout: "undefined\n" });
  });

  test("uses independent solve evidence when the new runtimes are unavailable", async () => {
    const db = await createTestDb();
    const fake = createFakeGateway();
    const env: Env = {
      db, gateway: fake.gateway, now: () => new Date("2026-01-01T00:00:00Z"), newId: () => crypto.randomUUID(),
      maxLlmCalls: 100, runs: undefined, defaultSlug: undefined, curriculum: () => Promise.resolve(null),
      forgetCurriculum: () => undefined, codeRunner: null, onGenerationStats: undefined,
    };
    const concept = { key: "output", name: "Reading output", description: "Trace a program's result.", prerequisite_keys: [], difficulty: 2, misconceptions: [] };
    const drafts = [1, 2, 3, 4].map((value) => {
      const language: "javascript" | "sql" = value % 2 === 0 ? "javascript" : "sql";
      const runCode = language === "javascript" ? "console.log(" + String(value) + ")" : "SELECT " + String(value) + " AS number";
      const answer = language === "javascript" ? String(value) : "number\n" + String(value);
      return {
        kind: "exact_value", prompt: "What does this program produce?\n" + runCode,
        answer, options: [], hints: ["Trace the output."], difficulty: 2, is_transfer: value === 4,
        wrong_answer_misconceptions: [], rubric_criteria: [], rubric_mistakes: [], rubric_no_credit: [],
        rubric_partial_min: 0, run_code: runCode, run_language: language,
      };
    });
    fake.script("examiner", { out: agentOutput({ questions: drafts }) });
    fake.script("solver", { out: agentOutput({ answers: drafts.map(({ answer }, index) => ({ number: index + 1, answer })) }) });
    const verified = await generateConceptQuestions(env, { userId: "alice", sessionId: null, budgetExceeded: false }, {
      topic: "CSC104", goal: "exam", level: "beginner", domain: "programming",
    }, [concept], concept);
    expect(verified?.map((draft) => ({ language: draft.run_language, tier: draft.verification_tier }))).toEqual(
      drafts.map(({ run_language }) => ({ language: run_language, tier: "model_agreed" })),
    );
    expect(fake.callsFor("solver")).toHaveLength(1);
  });

  test("routes SQL and JavaScript independently and leaves E-021 choice languages narrow", () => {
    const router = createCodeRunner();
    expect(router?.supports("sql")).toBe(true);
    expect(router?.supports("javascript")).toBe(true);
    expect(router?.supports("python")).toBe(true);
    expect(router?.supports("c")).toBe(true);
  });
});
