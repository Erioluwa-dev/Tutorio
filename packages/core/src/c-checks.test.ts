import { describe, expect, test } from "bun:test";
import { CODE_MESSAGES, compileErrorNote, gradeAnswer, programFor, SANDBOX_COMPILE_ERROR, type CodeExecutor, type Program } from "./answer-grading";
import { cPlatformProblems, formatDiagnostics, unsafeWarnings } from "./c-checks";
import { CodeFilesSchema, QuestionSchema, type Question } from "./curriculum";
import { draftProblems, type QuestionDraft } from "./generation";

const main = (body: string): string => `#include <stdio.h>\nint main(void) {\n${body}\n  return 0;\n}`;

describe("cPlatformProblems: output that depends on the platform", () => {
  test("rejects sizeof of long, size_t and pointers (ILP32 here, LP64 on a student's machine)", () => {
    for (const body of [
      'printf("%zu\\n", sizeof(long));',
      'printf("%zu\\n", sizeof(unsigned long));',
      'printf("%zu\\n", sizeof(long int));',
      'printf("%zu\\n", sizeof(size_t));',
      'printf("%zu\\n", sizeof(int *));',
      'printf("%zu\\n", sizeof(char*));',
      'printf("%zu\\n", sizeof(void **));',
      'printf("%zu\\n", sizeof(long double));',
    ]) {
      expect(cPlatformProblems(main(body)).length).toBeGreaterThan(0);
    }
  });

  test("allows sizeof of types that are the same everywhere that matters, and long long", () => {
    for (const body of ['printf("%zu\\n", sizeof(int));', 'printf("%zu\\n", sizeof(double));', 'printf("%zu\\n", sizeof(long long));', 'printf("%zu\\n", sizeof(char));']) {
      expect(cPlatformProblems(main(body))).toEqual([]);
    }
  });

  test("rejects addresses, platform limits, char signedness, time, randomness and input", () => {
    expect(cPlatformProblems(main('int x = 1; printf("%p\\n", (void *)&x);')).length).toBeGreaterThan(0);
    expect(cPlatformProblems("#include <limits.h>\n" + main('printf("%ld\\n", LONG_MAX);')).length).toBeGreaterThan(0);
    expect(cPlatformProblems(main('char c = (char)200; printf("%d\\n", c);')).length).toBeGreaterThan(0);
    expect(cPlatformProblems(main("char c = 'a'; c = (char)-5; printf(\"%d\\n\", c);")).length).toBeGreaterThan(0);
    expect(cPlatformProblems(main('printf("%d\\n", rand());')).length).toBeGreaterThan(0);
    expect(cPlatformProblems(main('printf("%ld\\n", (long)time(NULL));')).length).toBeGreaterThan(0);
    expect(cPlatformProblems(main('int n; scanf("%d", &n); printf("%d\\n", n);')).length).toBeGreaterThan(0);
  });

  test("ignores the same words inside comments and string literals", () => {
    expect(cPlatformProblems(main('printf("sizeof(long) is %s\\n", "platform dependent"); // sizeof(size_t) and rand()'))).toEqual([]);
    expect(cPlatformProblems(main('/* uses LONG_MAX */ printf("LONG_MAX\\n");'))).toEqual([]);
  });

  test("a well-defined program is clean", () => {
    expect(cPlatformProblems(main("int a[3] = {1, 2, 3}; int *p = a; p++; printf(\"%d\\n\", *p);"))).toEqual([]);
  });
});

describe("unsafeWarnings: compiler warnings that mean the output is no key", () => {
  const diag = (name: string): string => `main.c:3:5: warning: something is wrong [-W${name}]\n    3 |   code\n      |   ^`;
  test("flags uninitialised use, bounds, format strings, return type and unsequenced modification", () => {
    for (const w of ["uninitialized", "sometimes-uninitialized", "array-bounds", "format", "format-extra-args", "return-type", "unsequenced", "shift-count-overflow", "integer-overflow"]) {
      expect(unsafeWarnings(diag(w))).toHaveLength(1);
    }
  });
  test("ignores harmless warnings and errors", () => {
    expect(unsafeWarnings(diag("parentheses"))).toEqual([]);
    expect(unsafeWarnings(diag("bitwise-op-parentheses"))).toEqual([]);
    expect(unsafeWarnings("main.c:1:1: error: bad [-Wuninitialized]")).toEqual([]);
  });
});

describe("formatDiagnostics: what a student sees of the compiler's errors", () => {
  const raw = [
    "/tmp/work/build-123/main.c:4:13: error: expected ';' after expression",
    "    4 |   printf(\"x\")",
    "      |               ^",
    "      |               ;",
    "/tmp/work/build-123/main.c:3:5: warning: unused variable 'y' [-Wunused-variable]",
    "main.c:7:3: error: use of undeclared identifier 'z'",
    "main.c:7:3: note: did you mean 'y'?",
    "main.c:9:1: error: expected '}'",
    "main.c:12:1: error: a fourth error",
    "4 errors generated.",
  ].join("\n");

  test("shows the first three errors as `line N: message`, with no paths, warnings, notes or source lines", () => {
    expect(formatDiagnostics(raw)).toEqual(["line 4: expected ';' after expression", "line 7: use of undeclared identifier 'z'", "line 9: expected '}'"]);
  });

  test("strips internal paths that appear inside a message and caps each message", () => {
    const out = formatDiagnostics("main.c:1:10: fatal error: '/opt/secret/dir/foo.h' file not found\nmain.c:2:1: error: " + "x".repeat(500));
    expect(out[0]).toBe("line 1: 'foo.h' file not found");
    expect(out[1]?.length).toBeLessThanOrEqual(160);
    expect(out[1]?.endsWith("…")).toBe(true);
    expect(out.join("\n")).not.toContain("/opt");
  });

  test("keeps division and other slashes in a message", () => {
    expect(formatDiagnostics("main.c:2:9: error: invalid operands to binary expression ('int' and 'char *' / n/2)")[0]).toContain("n/2");
  });

  test("shows linker errors without line numbers or paths, and never a stack trace", () => {
    expect(formatDiagnostics("wasm-ld: error: /tmp/x/main.o: undefined symbol: helper")).toEqual(["main.o: undefined symbol: helper"]);
    expect(formatDiagnostics("Exit [Error]: Exited with status 1\n    at exit (file:///srv/app/bundle.js:411:17)")).toEqual([]);
  });

  test("the note is a friendly summary followed by the diagnostics; without diagnostics it is the generic error", () => {
    expect(compileErrorNote(["line 4: expected ';'"])).toBe([CODE_MESSAGES.compileError, "```", "line 4: expected ';'", "```"].join("\n"));
    expect(compileErrorNote([])).toBe(CODE_MESSAGES.error);
    expect(compileErrorNote(undefined)).toBe(CODE_MESSAGES.error);
  });
});

describe("grading a C code answer", () => {
  const question: Question = {
    id: "q", concept_ids: ["c"], variant_group: "g", difficulty: 1, answer_type: "code", language: "c",
    prompt: "Read n and print n doubled.", expected_answer: "10", code_input: "5\n", code_files: { "in.txt": "x" },
    is_transfer: false, source: "authored",
  };
  const seen: Program[] = [];
  const runs = (result: Awaited<ReturnType<CodeExecutor["run"]>>[number]): CodeExecutor => ({
    run: (programs) => {
      seen.push(...programs);
      return Promise.resolve([result]);
    },
  });

  test("the executor receives the language, source, stdin and files; plain Python questions still send a bare string", async () => {
    await gradeAnswer(question, "int main(void){}", { codeExecutor: runs({ ok: true, stdout: "10\n" }) });
    expect(seen[0]).toEqual({ language: "c", source: "int main(void){}", stdin: "5\n", files: { "in.txt": "x" } });
    expect(programFor({ ...question, language: undefined, code_input: undefined, code_files: undefined }, "print(1)")).toBe("print(1)");
  });

  test("a compile failure is incorrect with the compiler's errors in the note", async () => {
    const result = await gradeAnswer(question, "oops", {
      codeExecutor: runs({ ok: false, error: SANDBOX_COMPILE_ERROR, diagnostics: ["line 1: expected expression"] }),
    });
    expect(result).toEqual({ kind: "graded", outcome: "incorrect", note: compileErrorNote(["line 1: expected expression"]) });
  });

  test("a C run that cannot happen is ungraded, like Python", async () => {
    expect(await gradeAnswer(question, "x", { codeExecutor: runs({ ok: false, error: "sandbox unavailable" }) })).toEqual({
      kind: "graded", outcome: "insufficient_evidence", note: CODE_MESSAGES.unavailable,
    });
  });
});

describe("question and draft contracts for code", () => {
  const base = { id: "q", concept_ids: ["c"], variant_group: "g", difficulty: 1, answer_type: "code", prompt: "p", expected_answer: "1", is_transfer: false, source: "authored" };
  test("language, input and files are optional and capped", () => {
    expect(QuestionSchema.safeParse(base).success).toBe(true);
    expect(QuestionSchema.safeParse({ ...base, language: "c", code_input: "1 2\n", code_files: { "data.txt": "10 20" } }).success).toBe(true);
    expect(QuestionSchema.safeParse({ ...base, language: "rust" }).success).toBe(false);
    expect(QuestionSchema.safeParse({ ...base, code_input: "x".repeat(2001) }).success).toBe(false);
    expect(CodeFilesSchema.safeParse({ "../etc/passwd": "x" }).success).toBe(false);
    expect(CodeFilesSchema.safeParse({ "a/b.txt": "x" }).success).toBe(false);
    expect(CodeFilesSchema.safeParse(Object.fromEntries(["a", "b", "c", "d", "e", "f"].map((n) => [`${n}.txt`, "x"]))).success).toBe(false);
    expect(CodeFilesSchema.safeParse({ "big.txt": "x".repeat(8001) }).success).toBe(false);
  });

  test("a C run_code is accepted for a programming output question only when it is in the prompt", () => {
    const code = main('printf("3\\n");');
    const draft: QuestionDraft = {
      kind: "exact_value", prompt: `What does this print?\n\n\`\`\`c\n${code}\n\`\`\``, options: [], answer: "3", rubric: null, hints: ["a"],
      difficulty: 2, is_transfer: false, wrong_answer_misconceptions: [], run_code: code, run_language: "c",
    };
    expect(draftProblems(draft, "programming")).toEqual([]);
    expect(draftProblems({ ...draft, prompt: "What does it print?" }, "programming")).toContain("the program that is run must appear in the prompt");
    expect(draftProblems(draft, "math")).toContain("only programming questions can run C");
  });
});
