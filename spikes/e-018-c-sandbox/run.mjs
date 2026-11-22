// Throwaway spike (E-018): the parent half. Spawns worker.mjs under Node's permission model with an empty
// environment, narrow read grants, no writes and no child processes, and kills it on a timeout.
// Usage: node run.mjs            (runs every case in programs/ and prints a table)
import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const req = createRequire(join(here, "package.json"));
const clangEntry = req.resolve("@yowasp/clang"); // exports has no package.json subpath, so resolve the entry (gen/bundle.js)
const clangDir = dirname(dirname(clangEntry));
const shimEntry = req.resolve("@bjorn3/browser_wasi_shim");
const shimDir = dirname(dirname(shimEntry));

function runBatch(programs, { timeoutMs = 20_000, outputCap = 100_000 } = {}) {
  return new Promise((resolve) => {
    const started = performance.now();
    const child = spawn(
      process.execPath,
      ["--permission", `--allow-fs-read=${clangDir}/*`, `--allow-fs-read=${shimDir}/*`, `--allow-fs-read=${join(here, "worker.mjs")}`, "--max-old-space-size=256", join(here, "worker.mjs")],
      { env: {}, stdio: ["pipe", "pipe", "ignore"] },
    );
    let out = "";
    const timer = setTimeout(() => { child.kill("SIGKILL"); resolve({ killed: true, ms: performance.now() - started }); }, timeoutMs);
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (d) => { out += d; });
    child.on("close", () => {
      clearTimeout(timer);
      try { resolve({ results: JSON.parse(out.replace(/^READY\n/, "")), ms: performance.now() - started }); } catch { resolve({ crashed: true, raw: out.slice(0, 300), ms: performance.now() - started }); }
    });
    child.stdin.end(JSON.stringify({ programs, clangEntry, shimEntry, outputCap }));
  });
}

const src = (f) => readFileSync(join(here, "programs", f), "utf8");
const cases = [
  ["full.c (all features, stdin, preloaded file)", { source: src("full.c"), stdin: "5 bob\n", files: { "in.txt": "hello\n" } }],
  ["abi.c (sizes, qsort, math, fopen w+)", { source: src("abi.c"), stdin: "5 bob\n" }],
  ["bad.c (syntax error)", { source: src("bad.c") }],
  ["ub.c (out-of-bounds write)", { source: src("ub.c") }],
  ["flood.c (output cap)", { source: src("flood.c") }],
  ["rec.c (runaway recursion)", { source: src("rec.c") }],
  ["mem.c (memory hog)", { source: src("mem.c") }],
];
for (const [name, p] of cases) {
  const r = await runBatch([p]);
  const x = r.results?.[0];
  console.log(`${name}\n  ${Math.round(r.ms)} ms (whole child, cold)`, x ? JSON.stringify({ kind: x.kind, diag: x.diagnostics?.slice(0, 200), exit: x.exitCode, trap: x.trap, out: x.stdout?.slice(0, 160), files: x.files && Object.keys(x.files) }) : JSON.stringify(r).slice(0, 200));
}
const loop = await runBatch([{ source: src("loop.c") }], { timeoutMs: 4000 });
console.log("loop.c (infinite loop)\n ", Math.round(loop.ms), "ms", loop.killed ? "killed by parent timeout" : JSON.stringify(loop).slice(0, 200));
const batch = await runBatch(Array.from({ length: 10 }, (_, i) => ({ source: `#include <stdio.h>\nint main(void){ printf("%d\\n", ${i} * 2); return 0; }` })));
console.log("10 programs in one child:", Math.round(batch.ms), "ms total");
