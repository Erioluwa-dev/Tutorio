// Run after next build. Reconstruct the learning route's traced package in a clean directory,
// then execute the bundled sandbox there so the checkout cannot supply missing runtime assets.
import { copyFile, lstat, mkdir, mkdtemp, readFile, readlink, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { WHEELS } from "../../../packages/learning/src/pyodide-wheels";

const appRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const repoRoot = resolve(appRoot, "../..");
const trace = join(appRoot, ".next/server/app/(app)/learn/[sessionId]/page.js.nft.json");
const { files } = JSON.parse(await readFile(trace, "utf8")) as { files: string[] };
const required = ["pyodide.asm.wasm", "python_stdlib.zip", ...WHEELS.map((w) => w.file)];
for (const name of required) {
  if (!files.some((file) => file.endsWith(`/${name}`))) throw new Error(`Sandbox asset missing from route trace: ${name}`);
}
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
    entrypoints: [join(repoRoot, "packages/learning/src/sandbox.ts"), join(repoRoot, "packages/learning/src/maths-checker.ts")],
    target: "node",
    outdir: bundled,
    naming: "[name].mjs",
  });
  if (!result.success) throw new AggregateError(result.logs, "Sandbox smoke bundle failed");
  await mkdir(packagedApp, { recursive: true });
  const smoke = join(packagedApp, "sandbox-smoke.mjs");
  await writeFile(smoke, `
import assert from 'node:assert/strict';
import { createPyodideRunner } from './.next/server/chunks/sandbox-smoke/sandbox.mjs';
import { createMathChecker } from './.next/server/chunks/sandbox-smoke/maths-checker.mjs';
const runner = createPyodideRunner();
assert.ok(runner, 'Packaged Pyodide runtime must resolve');
const [code, blocked] = await runner.run(['print(6 * 7)', 'import js']);
assert.deepEqual(code, { ok: true, stdout: '42\\n' });
assert.equal(blocked.ok, false, 'Host bridge import must be blocked');
assert.equal(await createMathChecker(runner).check({ expected: '2x+2', response: '2(x+1)' }), 'equivalent');
console.log('Packaged sandbox: code execution, bridge isolation and SymPy equivalence passed.');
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
