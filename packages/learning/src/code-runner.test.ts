import { describe, expect, test } from "bun:test";
import { SANDBOX_UNAVAILABLE_ERROR, type Program } from "@tutorio/core";
import { combineRunners, createCodeRunner, languageOf } from "./code-runner";
import type { CodeRunner, RunResult } from "./sandbox";

const tag = (label: string, seen: Program[][]): CodeRunner => ({
  run: (programs) => {
    seen.push([...programs]);
    return Promise.resolve(programs.map((p): RunResult => ({ ok: true, stdout: `${label}:${typeof p === "string" ? p : p.source}` })));
  },
});
const unavailable: RunResult = { ok: false, error: SANDBOX_UNAVAILABLE_ERROR };
const c = (source: string): Program => ({ language: "c", source });

describe("the language router", () => {
  test("a bare string is Python; a spec carries its own language", () => {
    expect(languageOf("print(1)")).toBe("python");
    expect(languageOf({ language: "python", source: "x" })).toBe("python");
    expect(languageOf(c("x"))).toBe("c");
  });

  test("each program goes to its language's runner and results keep the order of the programs", async () => {
    const py: Program[][] = [];
    const cs: Program[][] = [];
    const router = combineRunners({ python: tag("py", py), c: tag("c", cs) });
    const results = await router?.run(["a", c("b"), { language: "python", source: "d" }, c("e")]);
    expect(results).toEqual([
      { ok: true, stdout: "py:a" },
      { ok: true, stdout: "c:b" },
      { ok: true, stdout: "py:d" },
      { ok: true, stdout: "c:e" },
    ]);
    expect(py).toEqual([["a", { language: "python", source: "d" }]]);
    expect(cs).toEqual([[c("b"), c("e")]]);
  });

  test("without a C runner, C programs are unavailable and Python still runs", async () => {
    const router = combineRunners({ python: tag("py", []), c: null });
    expect(router?.supports("python")).toBe(true);
    expect(router?.supports("c")).toBe(false);
    expect(await router?.run(["a", c("b")])).toEqual([{ ok: true, stdout: "py:a" }, unavailable]);
  });

  test("without a Python runner, Python programs are unavailable and C still runs", async () => {
    const router = combineRunners({ python: null, c: tag("c", []) });
    expect(router?.supports("python")).toBe(false);
    expect(await router?.run(["a", c("b")])).toEqual([unavailable, { ok: true, stdout: "c:b" }]);
  });

  test("a runner that fails to answer leaves its programs unavailable, not the others'", async () => {
    const router = combineRunners({ python: tag("py", []), c: { run: () => Promise.resolve([]) } });
    expect(await router?.run(["a", c("b")])).toEqual([{ ok: true, stdout: "py:a" }, unavailable]);
  });

  test("no runner at all gives no router", () => {
    expect(combineRunners({})).toBeNull();
    expect(combineRunners({ python: null, c: null })).toBeNull();
  });
});

describe("the production router, with the real sandboxes", () => {
  test("Python and C programs in one call run in their own sandboxes, in order", async () => {
    const runner = createCodeRunner();
    const results = await runner?.run([c('#include <stdio.h>\nint main(void){ puts("from c"); return 0; }'), "print('from python')", c("int main(void) { return }")]);
    expect(results?.[0]).toMatchObject({ ok: true, stdout: "from c\n" });
    expect(results?.[1]).toEqual({ ok: true, stdout: "from python\n" });
    expect(results?.[2]).toMatchObject({ ok: false, error: "compile error" });
  }, 90_000);

  test("a missing C toolchain never disables Python", async () => {
    const runner = createCodeRunner({ c: { clangDir: "/nonexistent/clang" } });
    const results = await runner?.run(["print(6 * 7)", c('int main(void){ return 0; }')]);
    expect(results).toEqual([{ ok: true, stdout: "42\n" }, unavailable]);
    expect(createCodeRunner({ enableC: false })?.supports("c")).toBe(false);
  }, 90_000);
});
