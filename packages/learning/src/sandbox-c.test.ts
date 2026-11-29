import { describe, expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CODE_MESSAGES, gradeAnswer, SANDBOX_COMPILE_ERROR, SANDBOX_TIMEOUT_ERROR, SANDBOX_UNAVAILABLE_ERROR, type Program, type Question } from "@tutorio/core";
import { createCRunner } from "./sandbox-c";

// Real clang-in-WebAssembly in a real child process: about 1 to 2 s to start, so programs are batched per test.
const runner = createCRunner({ runMs: 2_000 });
const SLOW = 60_000;
const c = (source: string, extra: { stdin?: string; files?: Record<string, string> } = {}): Program => ({ language: "c", source, ...extra });
const stdout = (r: { ok: boolean } | undefined): string => (r !== undefined && "stdout" in r ? String(r.stdout) : `<${JSON.stringify(r)}>`);

describe("C sandbox", () => {
  test("is available in this environment", () => {
    expect(runner).not.toBeNull();
  });

  test("runs real C: pointers, structs, unions, enums, macros, bit operations, string.h, malloc and printf formats", async () => {
    const results = await runner?.run([
      c(`#include <stdio.h>
#include <stdlib.h>
#include <string.h>
struct P { int x; double y; char name[16]; };
union U { int i; float f; };
enum Color { RED, GREEN = 5, BLUE };
#define SQ(x) ((x)*(x))
static void add(int *a, int b) { *a += b; }
int main(void) {
  int v = 3; int *p = &v; add(p, 4);
  struct P s; s.x = 7; s.y = 2.5; strcpy(s.name, "bob");
  char *h = malloc(10); strcpy(h, "heap"); strcat(h, "!");
  union U u; u.i = 1; enum Color col = BLUE;
  int arr[4] = {4, 3, 2, 1}; int *q = arr; q += 2;
  printf("%d %d|%d %.2f %s %zu|%s|%d %d %d|%d\\n", *p, SQ(4), s.x, s.y, s.name, strlen(s.name), h, u.i, col, (6 & 3) | (8 << 1), *q);
  printf("[%5.1f|%-4d|%04d|%x|%c]\\n", 3.14159, 42, 42, 255, 'A');
  free(h);
  return 3;
}`),
    ]);
    expect(results?.[0]).toEqual({
      ok: true,
      stdout: "7 16|7 2.50 bob 3|heap!|1 6 18|2\n[  3.1|42  |0042|ff|A]\n",
      exitCode: 3,
      warnings: [],
      files: {},
    });
  }, SLOW);

  test("each program starts clean: nothing a program wrote is visible to the next one", async () => {
    const writes = c('#include <stdio.h>\nint main(void){ FILE *f = fopen("leak.txt", "w"); fputs("secret", f); fclose(f); return 0; }');
    const reads = c('#include <stdio.h>\nint main(void){ FILE *f = fopen("leak.txt", "r"); puts(f ? "leaked" : "clean"); return 0; }');
    const results = await runner?.run([writes, reads]);
    expect(results?.[0]).toMatchObject({ ok: true, files: { "leak.txt": "secret" } });
    expect(stdout(results?.[1])).toBe("clean\n");
  }, SLOW);

  test("stdin reaches scanf and fgets; reading past the end gives EOF", async () => {
    const results = await runner?.run([
      c('#include <stdio.h>\nint main(void){ int a, b; char w[16]; int n = scanf("%d %d %15s", &a, &b, w); printf("%d %d %d %s\\n", n, a, b, w); n = scanf("%d", &a); printf("%d\\n", n == EOF); return 0; }', { stdin: "3 4 word\n" }),
      c('#include <stdio.h>\nint main(void){ char l[32]; while (fgets(l, 32, stdin)) printf("> %s", l); return 0; }', { stdin: "one\ntwo\n" }),
      c('#include <stdio.h>\nint main(void){ int a = 7; int n = scanf("%d", &a); printf("%d %d\\n", n, a); return 0; }'),
    ]);
    expect(results?.map(stdout)).toEqual(["3 3 4 word\n1\n", "> one\n> two\n", "-1 7\n"]);
  }, SLOW);

  test("files: a preloaded virtual file is readable, a written one comes back, and nothing outside the in-memory root exists", async () => {
    const results = await runner?.run([
      c(
        `#include <stdio.h>
int main(void) {
  FILE *in = fopen("numbers.txt", "r"); int a, b; fscanf(in, "%d %d", &a, &b); fclose(in);
  FILE *out = fopen("sum.txt", "w"); fprintf(out, "%d\\n", a + b); fclose(out);
  FILE *rw = fopen("scratch.txt", "w+"); fputs("line1\\nline2\\n", rw); rewind(rw); char l[16]; fgets(l, 16, rw); fclose(rw);
  printf("%d %s", a + b, l);
  return 0;
}`,
        { files: { "numbers.txt": "10 20\n" } },
      ),
      c('#include <stdio.h>\nint main(void){ const char *paths[] = {"missing.txt", "/etc/passwd", "../x", "/home/user/Tutorio/.env.local", "/proc/self/environ"}; for (int i = 0; i < 5; i++) { FILE *f = fopen(paths[i], "r"); printf("%d", f != NULL); } puts(""); return 0; }'),
    ]);
    expect(results?.[0]).toMatchObject({ ok: true, stdout: "30 line1\n", files: { "numbers.txt": "10 20\n", "sum.txt": "30\n", "scratch.txt": "line1\nline2\n" } });
    expect(stdout(results?.[1])).toBe("00000\n");
  }, SLOW);

  test("compile errors report the compiler's errors as `line N: message` and nothing else; warnings of undefined behaviour are returned", async () => {
    const results = await runner?.run([
      c("#include <stdio.h>\nint main(void) {\n  int x = ;\n  printf(\"%d\\n\", y)\n}\n"),
      c('#include <stdio.h>\nint main(void) { int x; printf("%d\\n", x); return 0; }'),
    ]);
    const first = results?.[0];
    expect(first?.ok).toBe(false);
    if (first !== undefined && !first.ok) {
      expect(first.error).toBe(SANDBOX_COMPILE_ERROR);
      expect(first.diagnostics?.length).toBeGreaterThan(0);
      expect(first.diagnostics?.length).toBeLessThanOrEqual(3);
      for (const d of first.diagnostics ?? []) {
        expect(d).toMatch(/^line \d+: /);
        expect(d).not.toMatch(/main\.c|\/tmp|\/home|node_modules/);
      }
    }
    const second = results?.[1];
    expect(second?.ok).toBe(true);
    if (second?.ok) expect(second.warnings?.some((w) => w.includes("uninitialized"))).toBe(true);
  }, SLOW);

  test("containment: a runaway loop, output flood, runaway recursion and out-of-bounds write each fail alone; the rest still run", async () => {
    const results = await runner?.run([
      c("int main(void) { for (;;) {} }"),
      c('#include <stdio.h>\nint main(void) { puts("before"); return 0; }'),
      c('#include <stdio.h>\nint main(void) { for (;;) puts("xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx"); }'),
      c("int f(int n) { return f(n + 1) + 1; }\nint main(void) { return f(0); }"),
      c("int main(void) { int a[3]; a[1000000] = 1; return 0; }"),
      c('#include <stdio.h>\n#include <stdlib.h>\nint main(void) { long n = 0; while (malloc(1 << 20)) n++; printf("%s\\n", n > 0 && n < 200 ? "bounded" : "unbounded"); return 0; }'),
      c('#include <stdio.h>\nint main(void) { puts("after"); return 0; }'),
    ]);
    expect(results?.[0]).toEqual({ ok: false, error: SANDBOX_TIMEOUT_ERROR });
    expect(stdout(results?.[1])).toBe("before\n");
    expect(results?.[2]).toEqual({ ok: false, error: SANDBOX_TIMEOUT_ERROR });
    expect(results?.[3]?.ok).toBe(false);
    expect(results?.[4]?.ok).toBe(false);
    expect(stdout(results?.[5])).toBe("bounded\n");
    expect(stdout(results?.[6])).toBe("after\n");
  }, SLOW);

  test("isolation: no secrets in the environment, no host files, no network, no processes", async () => {
    const results = await runner?.run([
      c(
        '#include <stdio.h>\n#include <stdlib.h>\nint main(void) { const char *names[] = {"DATABASE_URL", "OPENROUTER_API_KEY", "HOME", "PATH", "NODE_ENV", "SECRET"}; for (int i = 0; i < 6; i++) printf("%d", getenv(names[i]) != NULL); puts(""); return 0; }',
      ),
      c("int socket(int, int, int);\nint main(void) { return socket(2, 1, 0); }"),
      c('#include <stdlib.h>\nint main(void) { return system("echo hi"); }'),
    ]);
    expect(stdout(results?.[0])).toBe("000000\n");
    // A call into the host that the WASI shim does not provide cannot even be linked.
    expect(results?.[1]).toMatchObject({ ok: false });
    // system() exists in wasi-libc but has no process to start: it must fail rather than spawn.
    const sys = results?.[2];
    expect(sys !== undefined && (!sys.ok || sys.exitCode !== 0)).toBe(true);
  }, SLOW);

  test("a program longer than the limit is refused without starting a child", async () => {
    const result = await runner?.run([c("x".repeat(60_000))]);
    expect(result).toEqual([{ ok: false, error: SANDBOX_COMPILE_ERROR, diagnostics: ["line 1: the program is too long"] }]);
  });

  test("a program in another language is not this runner's to run", async () => {
    expect(await runner?.run(["print(1)", { language: "python", source: "print(1)" }])).toEqual([
      { ok: false, error: SANDBOX_UNAVAILABLE_ERROR },
      { ok: false, error: SANDBOX_UNAVAILABLE_ERROR },
    ]);
  });
});

describe("grading student C code in the real sandbox (T-003)", () => {
  const question: Question = {
    id: "q", concept_ids: ["c"], variant_group: "g", difficulty: 1, answer_type: "code", language: "c",
    prompt: "Read n and print n doubled.", expected_answer: "10", code_input: "5\n", is_transfer: false, source: "authored",
  };
  const grade = (code: string) => gradeAnswer(question, code, { codeExecutor: runner });

  test("matching output is correct; wrong output, a compile error and an endless loop are incorrect with a note", async () => {
    expect(await grade('#include <stdio.h>\nint main(void){ int n; scanf("%d", &n); printf("%d\\n", n * 2); return 0; }')).toEqual({ kind: "graded", outcome: "correct" });
    expect(await grade('#include <stdio.h>\nint main(void){ printf("11\\n"); return 0; }')).toEqual({ kind: "graded", outcome: "incorrect", note: CODE_MESSAGES.wrongOutput });
    const broken = await grade("int main(void) { return }");
    expect(broken).toMatchObject({ kind: "graded", outcome: "incorrect" });
    expect("note" in broken ? broken.note : "").toStartWith(CODE_MESSAGES.compileError);
    expect(await grade("int main(void){ for(;;){} }")).toEqual({ kind: "graded", outcome: "incorrect", note: CODE_MESSAGES.timeout });
  }, SLOW);
});

describe("a C sandbox that cannot start (infrastructure, not the student's code)", () => {
  const prog = c('#include <stdio.h>\nint main(void){ puts("hi"); return 0; }');

  test("a missing toolchain is retried, then reported as unavailable", async () => {
    const broken = createCRunner({ clangDir: mkdtempSync(join(tmpdir(), "no-clang-")) });
    expect(broken).not.toBeNull();
    expect(await broken?.run([prog, prog])).toEqual([
      { ok: false, error: SANDBOX_UNAVAILABLE_ERROR },
      { ok: false, error: SANDBOX_UNAVAILABLE_ERROR },
    ]);
  }, SLOW);

  test("loading past its time limit counts as unavailable, not as the program timing out", async () => {
    expect(await createCRunner({ loadMs: 1 })?.run([prog])).toEqual([{ ok: false, error: SANDBOX_UNAVAILABLE_ERROR }]);
  }, SLOW);
});

describe("the concurrency cap", () => {
  test("calls beyond the cap wait in a queue; one that waits too long reports the sandbox as unavailable", async () => {
    const capped = createCRunner({ concurrency: 1, queueTimeoutMs: 500, runMs: 2_500 });
    const slow = capped?.run([c("int main(void) { for (;;) {} }")]);
    await new Promise((r) => setTimeout(r, 100));
    const waited = await capped?.run([c('#include <stdio.h>\nint main(void){ puts("never"); return 0; }')]);
    expect(waited).toEqual([{ ok: false, error: SANDBOX_UNAVAILABLE_ERROR }]);
    expect(await slow).toEqual([{ ok: false, error: SANDBOX_TIMEOUT_ERROR }]);
  }, SLOW);

  test("with room in the queue, the second call runs once the first has finished", async () => {
    const capped = createCRunner({ concurrency: 1, queueTimeoutMs: 30_000 });
    const hello = (n: number) => c(`#include <stdio.h>\nint main(void){ printf("${String(n)}\\n"); return 0; }`);
    const [a, b] = await Promise.all([capped?.run([hello(1)]), capped?.run([hello(2)])]);
    expect([stdout(a?.[0]), stdout(b?.[0])]).toEqual(["1\n", "2\n"]);
  }, SLOW);
});
