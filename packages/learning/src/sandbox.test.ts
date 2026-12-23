import { describe, expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CODE_MESSAGES, gradeAnswer, SANDBOX_UNAVAILABLE_ERROR, type Question } from "@tutorio/core";
import { createPyodideRunner } from "./sandbox";

// Real Pyodide in a real child process: slow (about 2 s per batch), so programs are batched per test.
const runner = createPyodideRunner();
const SLOW = 60_000;

describe("Pyodide sandbox", () => {
  test("is available in this environment", () => {
    expect(runner).not.toBeNull();
  });

  test("captures exact output, including text printed without a newline, with a fresh namespace per program", async () => {
    const results = await runner?.run(["x = 5\nfor i in range(3):\n    print(i, end='')\nprint()\nprint(x * 2)", "print('x' in globals())"]);
    expect(results).toEqual([
      { ok: true, stdout: "012\n10\n" },
      { ok: true, stdout: "False\n" },
    ]);
  }, SLOW);

  test("output with no final newline stays with its own program, never the next one", async () => {
    const results = await runner?.run(["print('a', end='')", "print('b')"]);
    expect(results).toEqual([
      { ok: true, stdout: "a" },
      { ok: true, stdout: "b\n" },
    ]);
  }, SLOW);

  test("blocks every bridge to the host and exposes no secrets", async () => {
    const results = await runner?.run([
      "import js",
      "__import__('pyodide_js')",
      "import importlib\nimportlib.import_module('pyodide.http')",
      "import sys\nprint(sorted(m for m in sys.modules if m.split('.')[0] in ('js', 'pyodide', '_pyodide', 'pyodide_js', 'micropip') or m.startswith('_pyodide')))",
      "import os\nprint(sorted(k for k in os.environ if 'KEY' in k or 'SECRET' in k or 'DATABASE' in k))",
      "print(open('/home/user/Tutorio/.env.local').read())",
    ]);
    expect(results?.slice(0, 3).every((r) => !r.ok && r.error.includes("not available in the sandbox"))).toBe(true);
    expect(results?.[3]).toEqual({ ok: true, stdout: "[]\n" });
    expect(results?.[4]).toEqual({ ok: true, stdout: "[]\n" });
    expect(results?.[5]?.ok).toBe(false);
  }, SLOW);

  test("calls made in the same tick share a batch and each gets its own results", async () => {
    const [a, b] = await Promise.all([runner?.run(["print('a')", "print('b')"]), runner?.run(["print('c')"])]);
    expect(a).toEqual([{ ok: true, stdout: "a\n" }, { ok: true, stdout: "b\n" }]);
    expect(b).toEqual([{ ok: true, stdout: "c\n" }]);
  }, SLOW);

  test("a runaway program fails alone; the rest of the batch still runs", async () => {
    const results = await runner?.run(["while True:\n    pass", "print(6 * 7)", "1 / 0"]);
    expect(results?.[0]).toEqual({ ok: false, error: "timed out or crashed" });
    expect(results?.[1]).toEqual({ ok: true, stdout: "42\n" });
    expect(results?.[2]?.ok).toBe(false);
  }, SLOW);
});

describe("grading student code in the real sandbox (T-003)", () => {
  const question: Question = {
    id: "q", concept_ids: ["c"], variant_group: "g", difficulty: 1, answer_type: "code",
    prompt: "Print 1 to 3.", expected_answer: "1\n2\n3", is_transfer: false, source: "authored",
  };
  const grade = (code: string) => gradeAnswer(question, code, { codeExecutor: runner });

  test("matching output is correct; wrong output, errors and endless loops are incorrect with a friendly note", async () => {
    expect(await grade("for i in range(1, 4):\n    print(i)  ")).toEqual({ kind: "graded", outcome: "correct" });
    expect(await grade("print(1)")).toEqual({ kind: "graded", outcome: "incorrect", note: CODE_MESSAGES.wrongOutput });
    expect(await grade("print(undefined_name)")).toEqual({ kind: "graded", outcome: "incorrect", note: CODE_MESSAGES.error });
    expect(await grade("while True:\n    pass")).toEqual({ kind: "graded", outcome: "incorrect", note: CODE_MESSAGES.timeout });
  }, SLOW);
});

describe("a sandbox that cannot start (infrastructure, not the student's code)", () => {
  const question: Question = {
    id: "q", concept_ids: ["c"], variant_group: "g", difficulty: 1, answer_type: "code",
    prompt: "Print 1 to 3.", expected_answer: "1\n2\n3", is_transfer: false, source: "authored",
  };
  const correct = "for i in range(1, 4):\n    print(i)";

  test("a missing Pyodide install is retried, then reported as unavailable and graded as no evidence", async () => {
    const broken = createPyodideRunner({ pyodideDir: mkdtempSync(join(tmpdir(), "no-pyodide-")) });
    expect(broken).not.toBeNull();
    expect(await broken?.run([correct])).toEqual([{ ok: false, error: SANDBOX_UNAVAILABLE_ERROR }]);
    expect(await gradeAnswer(question, correct, { codeExecutor: broken })).toEqual({
      kind: "graded",
      outcome: "insufficient_evidence",
      note: CODE_MESSAGES.unavailable,
    });
  }, SLOW);

  test("Pyodide loading past its time limit counts as unavailable, not as the program timing out", async () => {
    const slow = createPyodideRunner({ loadMs: 1 });
    expect(await slow?.run([correct])).toEqual([{ ok: false, error: SANDBOX_UNAVAILABLE_ERROR }]);
  }, SLOW);
});
