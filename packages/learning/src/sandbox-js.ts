import { spawn } from "node:child_process";
import { basename, dirname, join } from "node:path";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import { SANDBOX_COMPILE_ERROR, SANDBOX_TIMEOUT_ERROR, SANDBOX_UNAVAILABLE_ERROR, type Program } from "@tutorio/core";
import type { CodeRunner, RunResult } from "./sandbox";
import { findNode, packageEntry } from "./sandbox-host";

// QuickJS runs in a separate Node child. The guest sees only a console.log bridge; no Node globals are copied in.
const WORKER = String.raw`
const chunks = [];
for await (const chunk of process.stdin) chunks.push(chunk);
const job = JSON.parse(Buffer.concat(chunks).toString("utf8"));
const { getQuickJS } = await import(job.quickjsEntry);
const QuickJS = await getQuickJS();
process.stdout.write("READY\n");
const emit = (result) => process.stdout.write("RESULT " + JSON.stringify(result) + "\n");
for (const source of job.programs) {
  const runtime = QuickJS.newRuntime();
  runtime.setMemoryLimit(job.memoryBytes);
  runtime.setMaxStackSize(job.stackBytes);
  const deadline = Date.now() + job.runMs;
  runtime.setInterruptHandler(() => Date.now() > deadline);
  const context = runtime.newContext();
  let output = "";
  let capped = false;
  const log = context.newFunction("log", (...args) => {
    const line = args.map((arg) => {
      const type = context.typeof(arg);
      if (type === "string") return context.getString(arg);
      if (type === "number") return String(context.getNumber(arg));
      if (type === "boolean" || type === "undefined") return String(context.dump(arg));
      return "[value]";
    }).join(" ");
    if (line.length + 1 > job.outputCap - output.length) { capped = true; throw new Error("output cap"); }
    output += line + "\n";
  });
  const consoleObject = context.newObject();
  context.setProp(consoleObject, "log", log);
  context.setProp(context.global, "console", consoleObject);
  log.dispose(); consoleObject.dispose();
  process.stdout.write("RUN\n");
  const result = context.evalCode(source);
  if (result.error) {
    result.error.dispose();
    emit(capped ? { kind: "output_cap" } : { kind: Date.now() > deadline ? "timeout" : "runtime_error" });
  } else {
    result.value.dispose();
    emit(capped ? { kind: "output_cap" } : { kind: "ran", stdout: output });
  }
  context.dispose(); runtime.dispose();
}
`;

const MAX_SOURCE_CHARS = 50_000;
const MAX_OUTPUT_CHARS = 200_000;
const RUN_MS = 3_000;
const LOAD_MS = 20_000;
const MEMORY_BYTES = 64 * 1024 * 1024;
const STACK_BYTES = 1024 * 1024;
const unavailable: RunResult = { ok: false, error: SANDBOX_UNAVAILABLE_ERROR };
const killed: RunResult = { ok: false, error: SANDBOX_TIMEOUT_ERROR };

function packageRoots(): { roots: string[]; entry: string } | null {
  const entry = packageEntry("quickjs-emscripten");
  if (entry === null) return null;
  const requireFromQuickJS = createRequire(entry);
  const names = ["quickjs-emscripten", "quickjs-emscripten-core", "@jitl/quickjs-wasmfile-release-sync", "@jitl/quickjs-ffi-types"];
  try {
    const entries = names.map((name) => requireFromQuickJS.resolve(name));
    const packageRoots = entries.map((path) => dirname(dirname(path)));
    const quickjsRoot = dirname(dirname(entry));
    const quickjsModules = join(quickjsRoot, "node_modules");
    const coreModules = join(packageRoots[1] ?? "", "node_modules");
    const releaseModules = join(packageRoots[2] ?? "", "node_modules");
    const aliases = [
      join(quickjsModules, "quickjs-emscripten-core"),
      join(quickjsModules, "@jitl", "quickjs-wasmfile-release-sync"),
      join(quickjsModules, "@jitl", "quickjs-ffi-types"),
      join(coreModules, "@jitl", "quickjs-ffi-types"),
      join(releaseModules, "@jitl", "quickjs-ffi-types"),
    ];
    const roots = [dirname(dirname(dirname(entry))), ...packageRoots, ...aliases];
    return { roots: [...new Set(roots)], entry };
  } catch {
    return null;
  }
}

function runChild(node: string, roots: readonly string[], entry: string, sources: readonly string[]): Promise<RunResult[]> {
  return new Promise((resolve) => {
    let store = dirname(entry);
    while (dirname(store) !== store && basename(store) !== ".bun") store = dirname(store);
    // Bun places transitive package links inside each store entry; Node resolves their package metadata via those aliases.
    // This grants read access only to installed dependency packages. Guest code still has no Node bridge or host globals.
    const storePermission = basename(store) === ".bun" ? `--allow-fs-read=${join(store, "*", "node_modules", "**")}` : "";
    const child = spawn(node, ["--permission", ...(storePermission === "" ? [] : [storePermission]), ...roots.flatMap((root) => [`--allow-fs-read=${root}`, `--allow-fs-read=${join(root, "*")}`]), "--max-old-space-size=256", "--input-type=module", "-e", WORKER], {
      env: {} as NodeJS.ProcessEnv, stdio: ["pipe", "pipe", "ignore"],
    });
    let buffer = "";
    let running = false;
    let settled = false;
    let current = 0;
    const results: RunResult[] = [];
    let timer: ReturnType<typeof setTimeout>;
    const finish = (value: RunResult[]): void => {
      if (settled) return;
      settled = true; clearTimeout(timer); child.kill("SIGKILL"); resolve(value);
    };
    const arm = (ms: number): void => { clearTimeout(timer); timer = setTimeout(() => finish(results.concat(sources.slice(results.length).map(() => running ? killed : unavailable))), ms); };
    arm(LOAD_MS);
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (part: string) => {
      buffer += part;
      if (buffer.length > MAX_OUTPUT_CHARS * 4) { finish(results.concat(sources.slice(results.length).map(() => killed))); return; }
      for (let nl = buffer.indexOf("\n"); nl !== -1; nl = buffer.indexOf("\n")) {
        const line = buffer.slice(0, nl); buffer = buffer.slice(nl + 1);
        if (line === "READY") arm(RUN_MS + LOAD_MS);
        else if (line === "RUN") { running = true; arm(RUN_MS + 100); }
        else if (line.startsWith("RESULT ")) {
          let raw: { kind: string; stdout?: string };
          try { raw = JSON.parse(line.slice(7)) as { kind: string; stdout?: string }; }
          catch { finish(results.concat(sources.slice(results.length).map(() => running ? killed : unavailable))); return; }
          results.push(raw.kind === "ran" ? { ok: true, stdout: raw.stdout ?? "" } : raw.kind === "output_cap" ? killed : { ok: false, error: raw.kind === "runtime_error" ? "program crashed" : SANDBOX_TIMEOUT_ERROR });
          current++;
          running = false;
          if (current === sources.length) { finish(results); return; }
          arm(RUN_MS + 100);
        }
      }
    });
    child.on("error", () => finish(sources.map(() => unavailable)));
    child.stdin.on("error", () => { /* close classifies an early exit as unavailable or a started program as failed */ });
    child.on("close", () => finish(results.concat(sources.slice(results.length).map(() => running ? killed : unavailable))));
    child.stdin.end(JSON.stringify({ quickjsEntry: pathToFileURL(entry).href, programs: sources, outputCap: MAX_OUTPUT_CHARS, runMs: RUN_MS, memoryBytes: MEMORY_BYTES, stackBytes: STACK_BYTES }));
  });
}

export function createJsRunner(): CodeRunner | null {
  const node = findNode();
  const pkg = packageRoots();
  if (node === null || pkg === null) return null;
  const slots = new JsSlots(2);
  return {
    supports: (language) => language === "javascript",
    async run(programs: readonly Program[]): Promise<RunResult[]> {
      const results = programs.map<RunResult>(() => unavailable);
      const jobs: { index: number; source: string }[] = [];
      programs.forEach((p, index) => {
        if (typeof p !== "string" && p.language === "javascript") {
          if (p.source.length > MAX_SOURCE_CHARS) results[index] = { ok: false, error: SANDBOX_COMPILE_ERROR, diagnostics: ["JavaScript program is too long"] };
          else jobs.push({ index, source: p.source });
        }
      });
      if (jobs.length === 0) return results;
      const release = await slots.acquire(20_000);
      if (release === null) {
        jobs.forEach(({ index }) => { results[index] = unavailable; });
        return results;
      }
      try {
        const ran = await runChild(node, pkg.roots, pkg.entry, jobs.map((job) => job.source));
        jobs.forEach(({ index }, i) => { results[index] = ran[i] ?? unavailable; });
      } finally { release(); }
      return results;
    },
  };
}

/** Bound child count and waiting callers to keep simultaneous checks from exhausting the host. */
class JsSlots {
  private free: number;
  private readonly waiters: (() => void)[] = [];
  constructor(size: number) { this.free = size; }
  acquire(timeoutMs: number): Promise<(() => void) | null> {
    const release = (): void => { const next = this.waiters.shift(); if (next === undefined) this.free += 1; else next(); };
    if (this.free > 0) { this.free -= 1; return Promise.resolve(release); }
    return new Promise((resolve) => {
      const grant = (): void => { clearTimeout(timer); resolve(release); };
      const timer = setTimeout(() => { const index = this.waiters.indexOf(grant); if (index !== -1) this.waiters.splice(index, 1); resolve(null); }, timeoutMs);
      this.waiters.push(grant);
    });
  }
}
