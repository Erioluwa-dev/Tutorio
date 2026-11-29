import { SANDBOX_COMPILE_ERROR, SANDBOX_UNAVAILABLE_ERROR, type Program } from "@tutorio/core";
import { createPyodideRunner, type CodeRunner, type RunOptions, type RunResult } from "./sandbox";

const MAX_SOURCE_CHARS = 50_000;
const MAX_FILE_CHARS = 8_000;
const MAX_OUTPUT_CHARS = 200_000;

/** SQL stays inside Pyodide's in-memory SQLite database; schema/data files are scripts, source is one query. */
export function createSqlRunner(python: CodeRunner | null = createPyodideRunner()): CodeRunner | null {
  if (python === null) return null;
  return {
    supports: (language) => language === "sql" && python.supports?.("python") !== false,
    async run(programs: readonly Program[], _options?: RunOptions): Promise<RunResult[]> {
      const results = programs.map<RunResult>(() => ({ ok: false, error: SANDBOX_UNAVAILABLE_ERROR }));
      const jobs: { index: number; source: string }[] = [];
      programs.forEach((p, index) => {
        if (typeof p !== "string" && p.language === "sql") {
          const schemaText = p.files?.["schema.sql"] ?? "";
          const dataText = p.files?.["data.sql"] ?? "";
          if (p.source.length > MAX_SOURCE_CHARS || schemaText.length > MAX_FILE_CHARS || dataText.length > MAX_FILE_CHARS) {
            results[index] = { ok: false, error: SANDBOX_COMPILE_ERROR, diagnostics: ["SQL source or setup file is too long"] };
            return;
          }
          const schema = JSON.stringify(schemaText);
          const data = JSON.stringify(dataText);
          const query = JSON.stringify(p.source);
          jobs.push({ index, source: `
import sqlite3
db = sqlite3.connect(':memory:')
def authorize(action, arg1, arg2, database, trigger):
    if action in (sqlite3.SQLITE_ATTACH, sqlite3.SQLITE_DETACH, sqlite3.SQLITE_PRAGMA):
        return sqlite3.SQLITE_DENY
    if action == sqlite3.SQLITE_FUNCTION and (arg2 or arg1 or '').lower() == 'load_extension':
        return sqlite3.SQLITE_DENY
    return sqlite3.SQLITE_OK
db.set_authorizer(authorize)
db.executescript(${schema})
db.executescript(${data})
source = ${query}
statements = []
pending = ''
for character in source:
    pending += character
    if character == ';' and sqlite3.complete_statement(pending):
        if pending.strip(): statements.append(pending.strip())
        pending = ''
if pending.strip(): statements.append(pending.strip())
if not statements:
    raise ValueError('query is empty')
db.executescript('\\n'.join(statements[:-1]))
cursor = db.execute(statements[-1])
if cursor.description:
    names = [column[0] for column in cursor.description]
    def cell(value):
        return value.replace('\\\\', '\\\\\\\\').replace('\\t', '\\\\t').replace('\\r', '\\\\r').replace('\\n', '\\\\n')
    written = 0
    for row in [names] + []:
        line = '\\t'.join(cell(str(value)) for value in row)
        written += len(line) + 1
        if written > ${String(MAX_OUTPUT_CHARS)}: raise RuntimeError('SQL output limit')
        print(line)
    for row in cursor:
        line = '\\t'.join(cell('NULL' if value is None else str(value)) for value in row)
        written += len(line) + 1
        if written > ${String(MAX_OUTPUT_CHARS)}: raise RuntimeError('SQL output limit')
        print(line)
db.close()
` });
        }
      });
      if (jobs.length === 0) return results;
      const ran = await python.run(jobs.map((job) => job.source), { sqlite: true });
      jobs.forEach(({ index }, i) => { results[index] = ran[i] ?? { ok: false, error: SANDBOX_UNAVAILABLE_ERROR }; });
      return results;
    },
  };
}
