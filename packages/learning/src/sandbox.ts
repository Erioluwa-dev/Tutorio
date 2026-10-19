import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import { delimiter, dirname, join } from "node:path";
import { pathToFileURL } from "node:url";

/** Outcome of running one generated program. `stdout` is everything it printed. */
export type RunResult = { ok: true; stdout: string } | { ok: false; error: string };

/** Runs generated Python programs in isolation (G-010). Injected so tests and hosts without Node can do without it. */
export interface CodeRunner {
  run(programs: readonly string[]): Promise<RunResult[]>;
}

// Executed in a child process, never in the app process. Layers, from the inside out:
// - Pyodide (CPython compiled to WebAssembly) has an in-memory file system and no sockets;
// - it gets no host JavaScript globals, and the modules that bridge to JavaScript cannot be imported;
// - the process runs under Node's permission model (read access to the Pyodide package only; no writes, no
//   child processes) with an empty environment, so even an escape to JavaScript finds no secrets or files;
// - the parent kills it on a timeout and caps its output.
const WORKER = String.raw`
import { constants } from "node:fs";
// Emscripten reads fs flag constants through process.binding, which the permission model denies.
process.binding = (name) => {
  if (name === "constants") return { fs: constants };
  throw new Error("process.binding is not available in the sandbox");
};
const chunks = [];
for await (const c of process.stdin) chunks.push(c);
const { programs, pyodideUrl } = JSON.parse(Buffer.concat(chunks).toString("utf8"));
const { loadPyodide } = await import(pyodideUrl);
const py = await loadPyodide({ jsglobals: {}, stdin: () => null });
let out = "";
const decoder = new TextDecoder();
py.setStdout({ write: (buf) => { out += decoder.decode(buf); return buf.length; } });
py.setStderr({ write: (buf) => buf.length });
py.runPython(${"`"}
import sys
class _Block:
    PREFIXES = ("js", "pyodide", "_pyodide", "micropip")
    def find_spec(self, name, path=None, target=None):
        if name.split(".")[0].startswith(self.PREFIXES):
            raise ImportError("module " + name + " is not available in the sandbox")
        return None
for _m in list(sys.modules):
    if _m.split(".")[0].startswith(_Block.PREFIXES):
        del sys.modules[_m]
sys.meta_path.insert(0, _Block())
del _Block, _m
${"`"});
const fresh = py.globals.get("dict");
const results = [];
for (const code of programs) {
  out = "";
  try {
    py.runPython(code, { globals: fresh() });
    results.push({ ok: true, stdout: out });
  } catch (e) {
    results.push({ ok: false, error: String(e).split("\n").filter(Boolean).slice(-1)[0] ?? "error" });
  }
}
process.stdout.write(JSON.stringify(results));
`;

// Pyodide takes ~2 s to load on a fast machine but over 8 s on a slow one, and the one-by-one retry loads it in parallel.
const LOAD_MS = 20_000;
const PER_PROGRAM_MS = 3_000;
const MAX_OUTPUT_CHARS = 200_000;

function findNode(): string | null {
  if (/(^|[\\/])node(\.exe)?$/.test(process.execPath)) return process.execPath;
  for (const dir of (process.env["PATH"] ?? "").split(delimiter)) {
    for (const name of ["node", "node.exe"]) {
      // Node is supplied by the runtime host; its PATH locations are not bundle assets.
      const candidate = join(/* turbopackIgnore: true */ dir, name);
      if (existsSync(/* turbopackIgnore: true */ candidate)) return candidate;
    }
  }
  return null;
}

/** Resolved at runtime from this module, then from the app's directory, so it also works inside a bundle. */
function findPyodide(): string | null {
  for (const base of [import.meta.url, pathToFileURL(join(process.cwd(), "package.json")).href]) {
    try {
      return dirname(createRequire(base).resolve("pyodide/package.json"));
    } catch {
      // Not resolvable from this base; try the next one.
    }
  }
  return null;
}

function runBatch(node: string, pyodideDir: string, programs: readonly string[]): Promise<RunResult[] | null> {
  return new Promise((resolve) => {
    const child = spawn(
      node,
      ["--permission", `--allow-fs-read=${join(pyodideDir, "*")}`, "--max-old-space-size=256", "--input-type=module", "-e", WORKER],
      // Nothing from the parent's environment: no keys or database URLs. NODE_ENV only because Next's types require it.
      { env: { NODE_ENV: "production" }, stdio: ["pipe", "pipe", "ignore"] },
    );
    let out = "";
    let settled = false;
    const finish = (value: RunResult[] | null): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(value);
    };
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      finish(null);
    }, LOAD_MS + PER_PROGRAM_MS * programs.length);
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (d: string) => {
      out += d;
      if (out.length > MAX_OUTPUT_CHARS) {
        child.kill("SIGKILL");
        finish(null);
      }
    });
    child.on("error", () => {
      finish(null);
    });
    child.on("close", () => {
      try {
        const parsed: unknown = JSON.parse(out);
        finish(Array.isArray(parsed) && parsed.length === programs.length ? (parsed as RunResult[]) : null);
      } catch {
        finish(null);
      }
    });
    child.stdin.end(JSON.stringify({ programs, pyodideUrl: pathToFileURL(join(pyodideDir, "pyodide.mjs")).href }));
  });
}

/**
 * A Pyodide runner, or null when Node or Pyodide is unavailable; generation then relies on the independent
 * solve alone. A batch that times out (one program looping forever) is retried one program at a time, so a
 * single bad program only fails itself.
 */
export function createPyodideRunner(): CodeRunner | null {
  const node = findNode();
  const pyodideDir = findPyodide();
  if (node === null || pyodideDir === null) return null;
  return {
    async run(programs) {
      if (programs.length === 0) return [];
      const batch = await runBatch(node, pyodideDir, programs);
      if (batch !== null) return batch;
      const one = async (p: string): Promise<RunResult> =>
        (await runBatch(node, pyodideDir, [p]))?.[0] ?? { ok: false, error: "timed out or crashed" };
      return Promise.all(programs.map(one));
    },
  };
}
