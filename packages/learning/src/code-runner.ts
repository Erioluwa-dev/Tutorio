import { SANDBOX_UNAVAILABLE_ERROR, type CodeLanguage, type Program } from "@tutorio/core";
import { createCRunner, type CRunnerOptions } from "./sandbox-c";
import { createPyodideRunner, type CodeRunner, type PyodideRunnerOptions, type RunResult } from "./sandbox";
import { createSqlRunner } from "./sandbox-sql";
import { createJsRunner } from "./sandbox-js";

/** The language a program is written in: a bare string is Python. */
export const languageOf = (p: Program): CodeLanguage => (typeof p === "string" ? "python" : p.language);

/** A runner plus the languages it can actually run, so callers can tell "no C here" from "C failed". */
export interface LanguageRunner extends CodeRunner {
  supports(language: CodeLanguage): boolean;
}

/**
 * Routes each program to its language's sandbox, keeping the order of results. A missing language runner is not
 * an error: its programs come back as "sandbox unavailable", so a missing C toolchain never disables Python. The
 * single `CodeRunner` interface is what callers see, so a separate sandbox service could replace either runner
 * (or this router) without touching them. Returns null when no language is available at all.
 */
export function combineRunners(runners: Partial<Record<CodeLanguage, CodeRunner | null>>): LanguageRunner | null {
  const python = runners.python ?? null;
  const c = runners.c ?? null;
  const sql = runners.sql ?? null;
  const javascript = runners.javascript ?? null;
  if (python === null && c === null && sql === null && javascript === null) return null;
  const unavailable: RunResult = { ok: false, error: SANDBOX_UNAVAILABLE_ERROR };
  return {
    supports: (language) => ({ python, c, sql, javascript })[language] !== null,
    async run(programs, options) {
      const results: RunResult[] = programs.map(() => unavailable);
      const routes: Record<"python" | "c" | "sql" | "javascript", CodeRunner | null> = { python, c, sql, javascript };
      const groups = Object.entries(routes).map(([language, runner]) => [runner, [] as number[], language] as const);
      programs.forEach((p, i) => {
        const group = groups.find(([, , language]) => language === languageOf(p));
        group?.[1].push(i);
      });
      await Promise.all(
        groups.map(async ([runner, indexes]) => {
          if (runner === null || indexes.length === 0) return;
          const ran = await runner.run(
            indexes.map((i) => programs[i] as Program),
            options,
          );
          indexes.forEach((i, k) => {
            results[i] = ran[k] ?? unavailable;
          });
        }),
      );
      return results;
    },
  };
}

export interface CodeRunnerOptions {
  python?: PyodideRunnerOptions;
  c?: CRunnerOptions;
  /** Set false to leave C out entirely. */
  enableC?: boolean;
}

/** The production runner: Pyodide for Python and clang-in-WebAssembly for C, either of which may be absent. */
export function createCodeRunner(opts: CodeRunnerOptions = {}): LanguageRunner | null {
  const python = createPyodideRunner(opts.python);
  return combineRunners({
    python,
    c: opts.enableC === false ? null : createCRunner(opts.c),
    sql: createSqlRunner(python),
    javascript: createJsRunner(),
  });
}
