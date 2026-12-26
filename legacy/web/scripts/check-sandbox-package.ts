// Run after next build. Reconstruct the learning route's traced package in a clean directory,
// then execute the bundled sandbox there so the checkout cannot supply missing runtime assets.
import { copyFile, lstat, mkdir, mkdtemp, readFile, readlink, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { WHEELS } from "../../../packages/learning/src/pyodide-wheels";

const appRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const repoRoot = resolve(appRoot, "../..");
const traceOf = (route: string): string => join(appRoot, `.next/server/app/(app)/${route}/page.js.nft.json`);
const trace = traceOf("learn/[sessionId]");
const { files } = JSON.parse(await readFile(trace, "utf8")) as { files: string[] };
const required = ["pyodide.asm.wasm", "python_stdlib.zip", ...WHEELS.map((w) => w.file)];
for (const name of required) {
  if (!files.some((file) => file.endsWith(`/${name}`))) throw new Error(`Sandbox asset missing from route trace: ${name}`);
}
const QUICKJS_ROUTES = ["learn/[sessionId]", "courses/new", "dashboard", "semester/[moduleId]", "semester/[moduleId]/mock", "semester/[moduleId]/mock/[mockId]", "api/jobs/tick", "semester/[moduleId]/papers/practice/[questionId]"];
for (const route of QUICKJS_ROUTES) {
  const routeTrace = route === "api/jobs/tick"
    ? join(appRoot, `.next/server/app/${route}/route.js.nft.json`)
    : join(appRoot, `.next/server/app/(app)/${route}/page.js.nft.json`);
  const filesForRoute = JSON.parse(await readFile(routeTrace, "utf8")) as { files: string[] };
  for (const marker of ["quickjs-emscripten-core", "quickjs-wasmfile-release-sync"]) {
    if (!filesForRoute.files.some((file) => file.includes(marker))) throw new Error(`QuickJS asset ${marker} missing from route trace: ${route}`);
  }
}

// The C toolchain (clang compiled to WebAssembly, E-018) is traced only into the routes that run code, so every
// route that needs it must carry it, and a route that does not run code must not. Print what it costs.
const C_ASSETS = ["llvm.core.wasm", "llvm-resources.tar", "bundle.js"];
const C_ROUTES = ["learn/[sessionId]", "courses/new", "dashboard", "semester/[moduleId]/mock", "semester/[moduleId]/mock/[mockId]"];
const NO_C_ROUTES = ["settings", "review", "admin"];
const tracedBytes = async (traceFile: string, match: (file: string) => boolean): Promise<number> => {
  const { files: traced } = JSON.parse(await readFile(traceFile, "utf8")) as { files: string[] };
  const seen = new Set<string>();
  let total = 0;
  for (const file of traced) {
    if (!match(file)) continue;
    const real = resolve(dirname(traceFile), file);
    if (seen.has(real)) continue;
    seen.add(real);
    total += await stat(real).then((s) => (s.isFile() ? s.size : 0), () => 0);
  }
  return total;
};
const isClang = (file: string): boolean => /yowasp/.test(file);
const mb = (n: number): string => `${(n / 1024 / 1024).toFixed(1)} MB`;
for (const route of C_ROUTES) {
  const { files: traced } = JSON.parse(await readFile(traceOf(route), "utf8")) as { files: string[] };
  for (const name of C_ASSETS) {
    if (!traced.some((file) => isClang(file) && file.endsWith(`/${name}`))) throw new Error(`C toolchain asset ${name} missing from the ${route} trace`);
  }
  if (!traced.some((file) => /browser_wasi_shim/.test(file))) throw new Error(`WASI shim missing from the ${route} trace`);
  console.log(`C toolchain traced into ${route}: ${mb(await tracedBytes(traceOf(route), (f) => isClang(f) || /browser_wasi_shim/.test(f)))}`);
}
for (const route of NO_C_ROUTES) {
  const { files: traced } = JSON.parse(await readFile(traceOf(route), "utf8")) as { files: string[] };
  if (traced.some(isClang)) throw new Error(`The ${route} route runs no code but carries the C toolchain`);
}
console.log(`Traced files of the learn route in total: ${mb(await tracedBytes(trace, () => true))}`);
const prefix = join(tmpdir(), "tutorio-sandbox-package-");
const packaged = await mkdtemp(prefix);
const destination = (source: string): string => {
  const rel = relative(repoRoot, source);
  if (rel.startsWith("..") || isAbsolute(rel)) throw new Error("Traced file is outside the repository");
  return join(packaged, rel);
};
try {
  const entries = await Promise.all(files.map(async (file) => {
    const source = resolve(dirname(trace), file);
    return { source, target: destination(source), stat: await lstat(source) };
  }));
  // Preserve workspace and dependency links, redirecting every link into the clean package.
  for (const entry of entries.filter((e) => e.stat.isSymbolicLink()).sort((a, b) => a.target.length - b.target.length)) {
    const linkTarget = destination(resolve(dirname(entry.source), await readlink(entry.source)));
    await mkdir(dirname(entry.target), { recursive: true });
    await mkdir(linkTarget, { recursive: true });
    await symlink(linkTarget, entry.target, process.platform === "win32" ? "junction" : "dir");
  }
  for (const entry of entries.filter((e) => e.stat.isFile())) {
    await mkdir(dirname(entry.target), { recursive: true });
    await copyFile(entry.source, entry.target);
  }
  const packagedApp = join(packaged, "apps/web");
  const bundled = join(packagedApp, ".next/server/chunks/sandbox-smoke");
  const result = await Bun.build({
    entrypoints: [join(repoRoot, "packages/learning/src/code-runner.ts"), join(repoRoot, "packages/learning/src/maths-checker.ts")],
    target: "node",
    outdir: bundled,
    naming: "[name].mjs",
  });
  if (!result.success) throw new AggregateError(result.logs, "Sandbox smoke bundle failed");
  await mkdir(packagedApp, { recursive: true });
  const smoke = join(packagedApp, "sandbox-smoke.mjs");
  await writeFile(smoke, `
import assert from 'node:assert/strict';
import { createCodeRunner } from './.next/server/chunks/sandbox-smoke/code-runner.mjs';
import { createMathChecker } from './.next/server/chunks/sandbox-smoke/maths-checker.mjs';
const runner = createCodeRunner();
assert.ok(runner, 'Packaged sandbox runtimes must resolve');
assert.ok(runner.supports('python'), 'Packaged Pyodide runtime must resolve');
assert.ok(runner.supports('c'), 'Packaged C toolchain must resolve');
assert.ok(runner.supports('sql'), 'Packaged SQLite runner must resolve');
assert.ok(runner.supports('javascript'), 'Packaged QuickJS runner must resolve');
const [code, blocked, js] = await runner.run(['print(6 * 7)', 'import js', { language: 'javascript', source: 'console.log(6 * 7)' }]);
assert.deepEqual(code, { ok: true, stdout: '42\\n' });
assert.equal(blocked.ok, false, 'Host bridge import must be blocked');
assert.deepEqual(js, { ok: true, stdout: '42\\n' });
const [sql] = await runner.run([{ language: 'sql', source: 'SELECT id, name FROM people ORDER BY id;', files: { 'schema.sql': 'CREATE TABLE people(id INTEGER, name TEXT);', 'data.sql': "INSERT INTO people VALUES(2, 'Bola'), (1, 'Ada');" } }]);
assert.deepEqual(sql, { ok: true, stdout: 'id\\tname\\n1\\tAda\\n2\\tBola\\n' });
assert.equal(await createMathChecker(runner).check({ expected: '2x+2', response: '2(x+1)' }), 'equivalent');
// C: compile and run with stdin and a virtual file, then a compile error that shows only path-free diagnostics.
const [c, bad] = await runner.run([
  { language: 'c', stdin: '6 7\\n', files: { 'in.txt': 'hi\\n' }, source: '#include <stdio.h>\\nint main(void){ int a, b; char l[8]; scanf("%d %d", &a, &b); FILE *f = fopen("in.txt", "r"); fgets(l, 8, f); printf("%d %s", a * b, l); return 0; }' },
  { language: 'c', source: 'int main(void) { return }' },
]);
assert.equal(c.ok, true, 'Packaged C program must run');
assert.equal(c.stdout, '42 hi\\n');
assert.equal(bad.ok, false);
assert.equal(bad.error, 'compile error');
assert.ok(bad.diagnostics.length > 0 && bad.diagnostics.every((d) => /^line \\d+: /.test(d) && !d.includes('/')), 'Diagnostics must be path-free');
console.log('Packaged sandbox: Python, C, SQL and JavaScript execution, isolation and SymPy equivalence passed.');
`);
  const run = spawnSync("node", [smoke], { cwd: packagedApp, encoding: "utf8", timeout: 120_000 });
  if (run.stdout) process.stdout.write(run.stdout);
  if (run.stderr) process.stderr.write(run.stderr);
  if (run.error) throw run.error;
  if (run.status !== 0) throw new Error(`Packaged sandbox exited ${String(run.status)}`);
} finally {
  // Only remove the temporary directory created by this script.
  if (!packaged.startsWith(prefix)) throw new Error("Unexpected sandbox package path");
  await rm(packaged, { recursive: true, force: true });
}
