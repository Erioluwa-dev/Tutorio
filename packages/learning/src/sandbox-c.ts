import { spawn } from "node:child_process";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import {
  SANDBOX_COMPILE_ERROR,
  SANDBOX_TIMEOUT_ERROR,
  SANDBOX_UNAVAILABLE_ERROR,
  formatDiagnostics,
  unsafeWarnings,
  type Program,
  type ProgramSpec,
} from "@tutorio/core";
import type { CodeRunner, RunResult } from "./sandbox";
import { findNode, packageEntry } from "./sandbox-host";

// C in the sandbox (E-018): clang compiled to WebAssembly (@yowasp/clang, pinned) compiles each program to
// wasm32-wasip1, and the program runs under a pure-JavaScript WASI shim (@bjorn3/browser_wasi_shim) whose file
// system is an in-memory map. Layers, from the inside out:
// - the program is WebAssembly: its only imports are the WASI calls the shim provides, so it has no sockets, no
//   host files and no processes; stdin, stdout and the files it can open are ours;
// - stdout is capped in the host callback, memory and stack are capped at link time;
// - the process runs under Node's permission model (read access to the two packages only; no writes, no child
//   processes) with an empty environment, and `fetch` and friends are removed before any program runs;
// - the parent kills it on a timeout (an infinite loop cannot be interrupted from inside), then runs the
//   remaining programs in a fresh child.
// Each `run` call gets its own child, so nothing is shared between callers; programs in one call share only the
// child process (the same trust domain, e.g. the drafts of one generated concept).
//
// Child protocol on stdout, one line each: READY once the toolchain is loaded, `RUN` when a program starts
// executing (compiling is over), `RESULT <json>` when it finished.
const WORKER = String.raw`
// The package logs download progress with console.log, which would corrupt the protocol.
console.log = console.info = console.warn = console.error = () => {};
const chunks = [];
for await (const c of process.stdin) chunks.push(c);
const job = JSON.parse(Buffer.concat(chunks).toString("utf8"));
const { runClang } = await import(job.clangEntry);
const { WASI, File, OpenFile, PreopenDirectory, Fd } = await import(job.shimEntry);
// Nothing a compiled program does can reach these, but nothing in the host needs them either.
for (const name of ["fetch", "WebSocket", "XMLHttpRequest", "EventSource"]) delete globalThis[name];
process.stdout.write("READY\n");

const enc = new TextEncoder();
const dec = new TextDecoder();
class Capped extends Fd {
  constructor(sink) { super(); this.sink = sink; }
  fd_write(data) {
    this.sink.text += dec.decode(data, { stream: true });
    if (this.sink.text.length > job.outputCap) { this.sink.capped = true; throw new Error("output cap"); }
    return { ret: 0, nwritten: data.byteLength };
  }
  fd_fdstat_get() {
    return { ret: 0, fdstat: { write_bytes(v) { v.setUint8(0, 4); v.setUint16(2, 0, true); v.setBigUint64(8, 0n, true); v.setBigUint64(16, 0n, true); } } };
  }
}
const emit = (r) => process.stdout.write("RESULT " + JSON.stringify(r) + "\n");

for (const p of job.programs) {
  const diagnostics = [];
  let wasm;
  try {
    const out = await runClang(
      ["clang", "--target=wasm32-wasip1", "-std=gnu17", "-O0", "-Wall", "-Wno-unused",
        "-Wl,--max-memory=" + job.maxMemoryBytes, "-Wl,-z,stack-size=" + job.stackBytes, "main.c", "-o", "main.wasm"],
      { "main.c": p.source },
      { decodeASCII: false, stderr: (b) => { if (b) diagnostics.push(dec.decode(b)); }, stdout: () => {} },
    );
    wasm = out["main.wasm"];
  } catch {
    emit({ kind: "compile_error", diagnostics: diagnostics.join("").slice(0, 20000) });
    continue;
  }
  const sink = { text: "", capped: false };
  const files = new Map(Object.entries(p.files ?? {}).map(([k, v]) => [k, new File(enc.encode(v))]));
  const root = new PreopenDirectory("/", files);
  const wasi = new WASI(["main"], [], [new OpenFile(new File(enc.encode(p.stdin ?? ""))), new Capped(sink), new Capped({ text: "", capped: false }), root], { debug: false });
  process.stdout.write("RUN\n");
  let exitCode = null;
  let trap = null;
  try {
    const inst = await WebAssembly.instantiate(await WebAssembly.compile(wasm), { wasi_snapshot_preview1: wasi.wasiImport });
    exitCode = wasi.start(inst);
  } catch (e) {
    trap = String(e).split("\n")[0].slice(0, 120);
  }
  const written = {};
  let total = 0;
  for (const [name, f] of root.dir.contents) {
    if (f instanceof File && total <= job.outputCap) { const text = dec.decode(f.data); total += text.length; written[name] = text; }
  }
  emit({ kind: sink.capped ? "output_cap" : trap === null ? "ran" : "trap", exitCode, stdout: sink.text, trap, files: written, diagnostics: diagnostics.join("").slice(0, 20000) });
}
`;

const LOAD_MS = 20_000;
const COMPILE_MS = 10_000;
const RUN_MS = 3_000;
/** Same cap as the Python sandbox. */
const MAX_OUTPUT_CHARS = 200_000;
/** Linear memory and stack are fixed at link time, so a program cannot grow past them. */
const MAX_MEMORY_BYTES = 64 * 1024 * 1024;
const STACK_BYTES = 1024 * 1024;
const MAX_SOURCE_CHARS = 50_000;
const DEFAULT_CONCURRENCY = 2;
const QUEUE_TIMEOUT_MS = 20_000;
/** A line from the child larger than this is not a result; the child is killed. */
const MAX_LINE_CHARS = MAX_OUTPUT_CHARS * 6 + 100_000;

export interface CRunnerOptions {
  /** Test seam: the @yowasp/clang package directory. Production resolves the installed package. */
  clangDir?: string;
  /** Children running at once (default 2). Further calls wait in a queue. */
  concurrency?: number;
  /** How long a call may wait for a free slot before it reports the sandbox as unavailable. */
  queueTimeoutMs?: number;
  /** How long loading the toolchain may take before the start counts as failed. */
  loadMs?: number;
  /** Per program: how long the compile may take. */
  compileMs?: number;
  /** Per program: how long the compiled program may run. */
  runMs?: number;
  outputCap?: number;
  maxMemoryBytes?: number;
}

interface Host {
  node: string;
  clangDir: string;
  clangEntry: string;
  shimDir: string;
  shimEntry: string;
  loadMs: number;
  compileMs: number;
  runMs: number;
  outputCap: number;
  maxMemoryBytes: number;
}

/** What the worker reports for one program. */
interface Raw {
  kind: "ran" | "trap" | "output_cap" | "compile_error";
  exitCode?: number | null;
  stdout?: string;
  trap?: string | null;
  files?: Record<string, string>;
  diagnostics?: string;
}

/** `end`: the child finished everything, never got started, or had to be killed on the program after `done`. */
type ChildOutcome = { done: Raw[]; end: "finished" | "infra" | "killed" };

const unavailable: RunResult = { ok: false, error: SANDBOX_UNAVAILABLE_ERROR };
const killed: RunResult = { ok: false, error: SANDBOX_TIMEOUT_ERROR };

function toResult(raw: Raw): RunResult {
  switch (raw.kind) {
    case "compile_error":
      return { ok: false, error: SANDBOX_COMPILE_ERROR, diagnostics: formatDiagnostics(raw.diagnostics ?? "") };
    // Runaway output ends the program the same way a runaway loop does.
    case "output_cap":
      return killed;
    case "trap":
      return { ok: false, error: "program crashed" };
    case "ran":
      return {
        ok: true,
        stdout: raw.stdout ?? "",
        exitCode: raw.exitCode ?? 0,
        warnings: unsafeWarnings(raw.diagnostics ?? ""),
        files: raw.files ?? {},
      };
  }
}

function runChild(host: Host, programs: readonly ProgramSpec[]): Promise<ChildOutcome> {
  return new Promise((resolve) => {
    const child = spawn(
      host.node,
      [
        "--permission",
        `--allow-fs-read=${join(host.clangDir, "*")}`,
        `--allow-fs-read=${join(host.shimDir, "*")}`,
        "--max-old-space-size=256",
        "--input-type=module",
        "-e",
        WORKER,
      ],
      // Nothing from the parent's environment: no keys or database URLs. NODE_ENV only because Next's types require it.
      { env: { NODE_ENV: "production" }, stdio: ["pipe", "pipe", "ignore"] },
    );
    const done: Raw[] = [];
    let buffer = "";
    let ready = false;
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const finish = (end: ChildOutcome["end"]): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      child.kill("SIGKILL");
      // Before READY nothing of the programs ran, so a failure there is the sandbox's own.
      resolve({ done, end: end === "killed" && !ready ? "infra" : end });
    };
    const arm = (ms: number): void => {
      clearTimeout(timer);
      timer = setTimeout(() => {
        finish("killed");
      }, ms);
    };
    arm(host.loadMs);
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      buffer += chunk;
      for (let nl = buffer.indexOf("\n"); nl !== -1; nl = buffer.indexOf("\n")) {
        const line = buffer.slice(0, nl);
        buffer = buffer.slice(nl + 1);
        if (line === "READY") {
          ready = true;
          arm(host.compileMs);
        } else if (line === "RUN") {
          arm(host.runMs);
        } else if (line.startsWith("RESULT ")) {
          try {
            done.push(JSON.parse(line.slice("RESULT ".length)) as Raw);
          } catch {
            finish("killed");
            return;
          }
          if (done.length === programs.length) finish("finished");
          else arm(host.compileMs);
        }
      }
      if (buffer.length > MAX_LINE_CHARS) finish("killed");
    });
    child.on("error", () => {
      finish("infra");
    });
    child.on("close", () => {
      // The child exiting on its own without finishing everything is a crash: blame the program it was on.
      finish(done.length === programs.length ? "finished" : "killed");
    });
    child.stdin.on("error", () => {
      // The child died before reading its job; "close" reports it.
    });
    child.stdin.end(
      JSON.stringify({
        programs: programs.map((p) => ({ source: p.source, stdin: p.stdin ?? "", files: p.files ?? {} })),
        clangEntry: pathToFileURL(host.clangEntry).href,
        shimEntry: pathToFileURL(host.shimEntry).href,
        outputCap: host.outputCap,
        maxMemoryBytes: host.maxMemoryBytes,
        stackBytes: STACK_BYTES,
      }),
    );
  });
}

/**
 * Runs the programs in order; a program that had to be killed fails alone and the rest continue in a fresh child.
 * A child that never started is retried once; if it still does not start, the rest are unavailable.
 */
async function runAll(host: Host, programs: readonly ProgramSpec[]): Promise<RunResult[]> {
  const results: RunResult[] = [];
  let infraFailures = 0;
  while (results.length < programs.length) {
    const rest = programs.slice(results.length);
    const outcome = await runChild(host, rest);
    results.push(...outcome.done.map(toResult));
    if (outcome.end === "finished") break;
    if (outcome.end === "infra") {
      infraFailures += 1;
      if (infraFailures >= 2) break;
      continue;
    }
    // Killed on the program after the ones that finished.
    results.push(killed);
  }
  while (results.length < programs.length) results.push(unavailable);
  return results;
}

/** Counts running calls and queues the rest; a waiter gives up after `timeoutMs`. */
class Slots {
  private free: number;
  private readonly waiters: (() => void)[] = [];
  constructor(size: number) {
    this.free = Math.max(1, Math.floor(size));
  }
  /** Resolves with a release function, or null if no slot came free in time. */
  acquire(timeoutMs: number): Promise<(() => void) | null> {
    const release = (): void => {
      const next = this.waiters.shift();
      if (next === undefined) this.free += 1;
      else next();
    };
    if (this.free > 0) {
      this.free -= 1;
      return Promise.resolve(release);
    }
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        const at = this.waiters.indexOf(grant);
        if (at !== -1) this.waiters.splice(at, 1);
        resolve(null);
      }, timeoutMs);
      const grant = (): void => {
        clearTimeout(timer);
        resolve(release);
      };
      this.waiters.push(grant);
    });
  }
}

/** The package directory for a bare name whose entry point sits one folder deep (`gen/bundle.js`, `dist/index.js`). */
function packageRootOf(name: string): { root: string; entry: string } | null {
  const entry = packageEntry(name);
  return entry === null ? null : { root: dirname(dirname(entry)), entry };
}

const asSpec = (p: Program): ProgramSpec | null => (typeof p === "string" ? null : p.language === "c" ? p : null);

/**
 * A C runner, or null when Node or the clang toolchain is unavailable; callers then fall back as they do without
 * Python (generation relies on the independent solve; a student run says it could not be run). Only `c` programs
 * are accepted here; `createCodeRunner` routes by language.
 */
export function createCRunner(opts: CRunnerOptions = {}): CodeRunner | null {
  const node = findNode();
  const clang = opts.clangDir === undefined ? packageRootOf("@yowasp/clang") : { root: opts.clangDir, entry: join(opts.clangDir, "gen", "bundle.js") };
  const shim = packageRootOf("@bjorn3/browser_wasi_shim");
  if (node === null || clang === null || shim === null) return null;
  const host: Host = {
    node,
    clangDir: clang.root,
    clangEntry: clang.entry,
    shimDir: shim.root,
    shimEntry: shim.entry,
    loadMs: opts.loadMs ?? LOAD_MS,
    compileMs: opts.compileMs ?? COMPILE_MS,
    runMs: opts.runMs ?? RUN_MS,
    outputCap: opts.outputCap ?? MAX_OUTPUT_CHARS,
    maxMemoryBytes: opts.maxMemoryBytes ?? MAX_MEMORY_BYTES,
  };
  // The toolchain is only read (by the child) when a C program arrives, so creating the runner loads nothing. A
  // toolchain that is missing on disk still gives a runner: its failure shows as "unavailable" after the retry.
  return makeRunner(host, opts);
}

function makeRunner(host: Host, opts: CRunnerOptions): CodeRunner {
  const slots = new Slots(opts.concurrency ?? DEFAULT_CONCURRENCY);
  const queueMs = opts.queueTimeoutMs ?? QUEUE_TIMEOUT_MS;
  return {
    async run(programs) {
      if (programs.length === 0) return [];
      const specs = programs.map(asSpec);
      const runnable = specs.flatMap((s) => (s === null ? [] : [s]));
      const results: RunResult[] = programs.map(() => unavailable);
      if (runnable.length === 0) return results;
      const tooLong = (s: ProgramSpec): boolean => s.source.length > MAX_SOURCE_CHARS;
      const accepted = runnable.filter((s) => !tooLong(s));
      let ran: RunResult[] = [];
      if (accepted.length > 0) {
        const release = await slots.acquire(queueMs);
        if (release === null) ran = accepted.map(() => unavailable);
        else {
          try {
            ran = await runAll(host, accepted);
          } finally {
            release();
          }
        }
      }
      let at = 0;
      specs.forEach((s, i) => {
        if (s === null) return;
        results[i] = tooLong(s) ? { ok: false, error: SANDBOX_COMPILE_ERROR, diagnostics: ["line 1: the program is too long"] } : (ran[at++] ?? unavailable);
      });
      return results;
    },
  };
}
