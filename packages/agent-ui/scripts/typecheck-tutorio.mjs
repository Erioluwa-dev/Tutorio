// Strict check for Tutorio-owned code. tsc follows imports, so the test file pulls vendored files into
// the program and reports their strict-mode errors too. Vendored code is checked by tsconfig.json
// instead; here only errors in src/tutorio/ (or errors with no file, e.g. a broken config) fail.
import { spawnSync } from "node:child_process"

const run = spawnSync("bunx", ["tsc", "--noEmit", "-p", "tsconfig.tutorio.json"], { encoding: "utf8" })
const lines = `${run.stdout}${run.stderr}`.split("\n")
const diagnostic = /^(.+?)\(\d+,\d+\): error TS\d+/
const own = []
let ignored = 0
for (const line of lines) {
  if (!/error TS\d+/.test(line)) continue
  const match = diagnostic.exec(line)
  if (!match) own.push(line)
  else if (match[1].startsWith("src/tutorio/")) own.push(line)
  else ignored += 1
}
if (own.length === 0 && run.status !== 0 && ignored === 0) own.push(`tsc exited ${String(run.status)} without diagnostics`)
if (own.length > 0) {
  console.error(own.join("\n"))
  process.exit(1)
}
console.log(`tutorio strict typecheck ok (${String(ignored)} vendored diagnostics ignored)`)
