import { describe, expect, test } from "bun:test";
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

  test("a runaway program fails alone; the rest of the batch still runs", async () => {
    const results = await runner?.run(["while True:\n    pass", "print(6 * 7)", "1 / 0"]);
    expect(results?.[0]).toEqual({ ok: false, error: "timed out or crashed" });
    expect(results?.[1]).toEqual({ ok: true, stdout: "42\n" });
    expect(results?.[2]?.ok).toBe(false);
  }, SLOW);
});
