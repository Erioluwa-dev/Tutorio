import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { SANDBOX_TIMEOUT_ERROR, SANDBOX_UNAVAILABLE_ERROR, type CodeLanguage, type ExecutionResult, type Program } from "@tutorio/core";
import { MATH_WHEELS, SQLITE_WHEELS, WHEELS } from "./pyodide-wheels";
import { findNode, packageDir } from "./sandbox-host";

/** Outcome of running one generated program. `stdout` is everything it printed. */
export type RunResult = ExecutionResult;

/**
 * Runs generated or student programs in isolation (G-010, T-003). Injected so tests and hosts without Node can do
 * without it. A bare string is Python; `createCodeRunner` routes other languages to their own sandbox.
 */
export interface CodeRunner {
  run(programs: readonly Program[], options?: RunOptions): Promise<RunResult[]>;
  /** Whether this runner can run the language at all (absent: Python only). A language it cannot run is verified another way. */
  supports?(language: CodeLanguage): boolean;
}

export interface RunOptions {
  /** Make `import sympy` work: loads the SymPy wheels fetched at install (offline, hash-checked) before the programs run. T-002. */
  sympy?: boolean;
  /** Load the pinned sqlite3 extension wheel for SQL execution. */
  sqlite?: boolean;
}


// Executed in a child process, never in the app process. Layers, from the inside out:
// - Pyodide (CPython compiled to WebAssembly) has an in-memory file system and no sockets;
// - it gets no host JavaScript globals, and the modules that bridge to JavaScript cannot be imported;
// - the process runs under Node's permission model (read access to the Pyodide package only; no writes, no
//   child processes) with an empty environment, so even an escape to JavaScript finds no secrets or files;
// - the parent kills it on a timeout and caps its output.
const WORKER = String.raw`
import { constants, readFileSync } from "node:fs";
import { createHash } from "node:crypto";
// Emscripten reads fs flag constants through process.binding, which the permission model denies.
process.binding = (name) => {
  if (name === "constants") return { fs: constants };
  throw new Error("process.binding is not available in the sandbox");
};
const chunks = [];
for await (const c of process.stdin) chunks.push(c);
const { programs, pyodideUrl, wheels } = JSON.parse(Buffer.concat(chunks).toString("utf8"));
const { loadPyodide } = await import(pyodideUrl);
const py = await loadPyodide({ jsglobals: {}, stdin: () => null });
let out = "";
let capped = false;
const decoder = new TextDecoder();
py.setStdout({ write: (buf) => {
  const text = decoder.decode(buf);
  if (out.length + text.length > 200000) { capped = true; throw new Error("output cap"); }
  out += text; return buf.length;
} });
py.setStderr({ write: (buf) => buf.length });
py.runPython(${"`"}
import sys, re
class _Block:
    # "js", "micropip" and anything named pyodide or _pyodide*; not "json" and friends.
    PATTERN = re.compile(r"^(js|micropip|_?pyodide\\w*)$")
    def find_spec(self, name, path=None, target=None):
        if self.PATTERN.match(name.split(".")[0]):
            raise ImportError("module " + name + " is not available in the sandbox")
        return None
for _m in list(sys.modules):
    if _Block.PATTERN.match(_m.split(".")[0]):
        del sys.modules[_m]
sys.meta_path.insert(0, _Block())
del _Block, _m
${"`"});
for (const w of wheels) {
  const bytes = readFileSync(w.path);
  if (createHash("sha256").update(bytes).digest("hex") !== w.sha256) throw new Error("wheel hash mismatch: " + w.path);
  py.unpackArchive(new Uint8Array(bytes), "wheel");
}
process.stdout.write("READY\n");
const fresh = py.globals.get("dict");
// Python buffers text printed without a newline; flushing after every program keeps it with that program.
const flushStdout = py.runPython("import sys\nsys.stdout.flush");
const drain = () => { try { flushStdout(); } catch { capped = true; } };
const results = [];
for (const code of programs) {
  out = "";
  capped = false;
  try {
    py.runPython(code, { globals: fresh() });
    drain();
    results.push(capped ? { ok: false, error: "timed out or crashed" } : { ok: true, stdout: out });
  } catch (e) {
    drain();
    results.push(capped ? { ok: false, error: "timed out or crashed" } : { ok: false, error: String(e).split("\n").filter(Boolean).slice(-1)[0] ?? "error" });
  }
}
process.stdout.write(JSON.stringify(results));
`;

// Pyodide takes ~2 s to load on a fast machine but over 8 s on a slow one, and the one-by-one retry loads it in parallel.
const LOAD_MS = 20_000;
const PER_PROGRAM_MS = 3_000;
// Importing SymPy costs a few seconds more, and simplifying a hostile expression can run long.
const SYMPY_EXTRA_MS = 30_000;
const MAX_OUTPUT_CHARS = 200_000;
// The worker prints this once Pyodide (and any wheels) are loaded, so the parent can tell a failure to start from a program that ran.
const READY_MARK = "READY\n";

/** A batch either finished, failed to start (infrastructure), or started and then did not finish (the program's doing). */
type BatchOutcome = { kind: "done"; results: RunResult[] } | { kind: "infra" } | { kind: "program" };

/** Resolve wheels from their owning package, without probing or tracing the application root. */
function findWheelDir(): string | null {
  const learningDir = packageDir("@tutorio/learning/package.json");
  if (learningDir === null) return null;
  const dir = join(/* turbopackIgnore: true */ learningDir, "vendor", "pyodide");
  return WHEELS.every((w) => existsSync(/* turbopackIgnore: true */ join(dir, w.file))) ? dir : null;
}

interface Host {
  node: string;
  pyodideDir: string;
  /** How long Pyodide (and any wheels) may take to load before the start counts as failed. */
  loadMs: number;
  wheelDir: string | null;
}

function runBatch(host: Host, programs: readonly string[], options: { sympy: boolean; sqlite: boolean }): Promise<BatchOutcome> {
  const { node, pyodideDir } = host;
  const needed = [...(options.sympy ? MATH_WHEELS : []), ...(options.sqlite ? SQLITE_WHEELS : [])];
  const wheels = needed.length > 0 && host.wheelDir !== null ? needed.map((w) => ({ path: join(host.wheelDir ?? "", w.file), sha256: w.sha256 })) : [];
  if (needed.length > 0 && wheels.length !== needed.length) return Promise.resolve({ kind: "infra" });
  return new Promise((resolve) => {
    const child = spawn(
      node,
      [
        "--permission",
        `--allow-fs-read=${join(pyodideDir, "*")}`,
        ...(needed.length > 0 && host.wheelDir !== null ? [`--allow-fs-read=${join(host.wheelDir, "*")}`] : []),
        "--max-old-space-size=256",
        "--input-type=module",
        "-e",
        WORKER,
      ],
      // Nothing from the parent's environment: no keys or database URLs. NODE_ENV only because Next's types require it.
      { env: { NODE_ENV: "production" }, stdio: ["pipe", "pipe", "ignore"] },
    );
    let out = "";
    let ready = false;
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const finish = (value: BatchOutcome): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(value);
    };
    const kill = (): void => {
      child.kill("SIGKILL");
      // Before the READY mark nothing of the programs ran, so a timeout there is the sandbox's own failure.
      finish({ kind: ready ? "program" : "infra" });
    };
    const extra = needed.length > 0 ? SYMPY_EXTRA_MS : 0;
    timer = setTimeout(kill, host.loadMs + extra);
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (d: string) => {
      out += d;
      if (!ready && out.startsWith(READY_MARK)) {
        ready = true;
        out = out.slice(READY_MARK.length);
        clearTimeout(timer);
        timer = setTimeout(kill, extra + PER_PROGRAM_MS * programs.length);
      }
      if (out.length > MAX_OUTPUT_CHARS) kill();
    });
    child.on("error", () => {
      finish({ kind: "infra" });
    });
    child.on("close", () => {
      if (!ready) {
        finish({ kind: "infra" });
        return;
      }
      try {
        const parsed: unknown = JSON.parse(out);
        finish(Array.isArray(parsed) && parsed.length === programs.length ? { kind: "done", results: parsed as RunResult[] } : { kind: "program" });
      } catch {
        finish({ kind: "program" });
      }
    });
    child.stdin.end(JSON.stringify({ programs, wheels, pyodideUrl: pathToFileURL(join(pyodideDir, "pyodide.mjs")).href }));
  });
}

/**
 * A Pyodide runner, or null when Node or Pyodide is unavailable; generation then relies on the independent
 * solve alone. A batch that times out (one program looping forever) is retried one program at a time, so a
 * single bad program only fails itself.
 */
/** Test seams only: production always uses the installed Pyodide and the default load timeout. */
export interface PyodideRunnerOptions {
  pyodideDir?: string;
  loadMs?: number;
}

export function createPyodideRunner(opts: PyodideRunnerOptions = {}): CodeRunner | null {
  const node = findNode();
  const pyodideDir = opts.pyodideDir ?? packageDir("pyodide/package.json");
  if (node === null || pyodideDir === null) return null;
  const host: Host = { node, pyodideDir, wheelDir: findWheelDir(), loadMs: opts.loadMs ?? LOAD_MS };
  const killed: RunResult = { ok: false, error: SANDBOX_TIMEOUT_ERROR };
  const unavailable: RunResult = { ok: false, error: SANDBOX_UNAVAILABLE_ERROR };
  // A sandbox that failed to start is retried once; if it still fails, that says nothing about the program.
  const attempt = async (batch: readonly string[], options: { sympy: boolean; sqlite: boolean }): Promise<BatchOutcome> => {
    const first = await runBatch(host, batch, options);
    return first.kind === "infra" ? runBatch(host, batch, options) : first;
  };
  const runNow = async (programs: readonly string[], options: { sympy: boolean; sqlite: boolean }): Promise<RunResult[]> => {
    const batch = await attempt(programs, options);
    if (batch.kind === "done") return batch.results;
    if (batch.kind === "infra") return programs.map(() => unavailable);
    // A single program already ran alone: retrying would only wait out the timeout twice.
    if (programs.length === 1) return [killed];
    const one = async (p: string): Promise<RunResult> => {
      const r = await attempt([p], options);
      return r.kind === "done" ? (r.results[0] ?? killed) : r.kind === "infra" ? unavailable : killed;
    };
    return Promise.all(programs.map(one));
  };

  // Calls made in the same tick (grading an answer and checking its working) share one child process, because
  // loading Pyodide and SymPy is the cost that matters. Each program still gets a fresh namespace.
  let pending: { programs: readonly string[]; options: { sympy: boolean; sqlite: boolean }; resolve: (r: RunResult[]) => void }[] = [];
  const flush = (): void => {
    const calls = pending;
    pending = [];
    for (const options of [{ sympy: false, sqlite: false }, { sympy: true, sqlite: false }, { sympy: false, sqlite: true }, { sympy: true, sqlite: true }]) {
      const group = calls.filter((c) => c.options.sympy === options.sympy && c.options.sqlite === options.sqlite);
      if (group.length === 0) continue;
      void runNow(group.flatMap((c) => c.programs), options).then((all) => {
        let at = 0;
        for (const c of group) {
          c.resolve(all.slice(at, at + c.programs.length));
          at += c.programs.length;
        }
      });
    }
  };
  return {
    run(programs, options) {
      if (programs.length === 0) return Promise.resolve([]);
      // Only Python runs here; another language's program is not this runner's to run (the router sends it elsewhere).
      const python = programs.flatMap((p, i) => (typeof p === "string" ? [{ i, source: p }] : p.language === "python" ? [{ i, source: p.source }] : []));
      if (python.length === 0) return Promise.resolve(programs.map(() => unavailable));
      return new Promise((resolve) => {
        if (pending.length === 0) queueMicrotask(flush);
        pending.push({
          programs: python.map((p) => p.source),
          options: { sympy: options?.sympy === true, sqlite: options?.sqlite === true },
          resolve: (results) => {
            const merged: RunResult[] = programs.map(() => unavailable);
            python.forEach((p, k) => {
              merged[p.i] = results[k] ?? unavailable;
            });
            resolve(merged);
          },
        });
      });
    },
  };
}
