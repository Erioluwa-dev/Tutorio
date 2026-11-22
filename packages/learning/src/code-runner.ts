import { SANDBOX_UNAVAILABLE_ERROR, type CodeLanguage, type Program } from "@tutorio/core";
import { createCRunner, type CRunnerOptions } from "./sandbox-c";
import { createPyodideRunner, type CodeRunner, type PyodideRunnerOptions, type RunResult } from "./sandbox";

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
  if (python === null && c === null) return null;
  const unavailable: RunResult = { ok: false, error: SANDBOX_UNAVAILABLE_ERROR };
  return {
    supports: (language) => (language === "python" ? python !== null : c !== null),
    async run(programs, options) {
      const results: RunResult[] = programs.map(() => unavailable);
      const groups: [CodeRunner | null, number[]][] = [
        [python, []],
        [c, []],
      ];
      programs.forEach((p, i) => {
        groups[languageOf(p) === "python" ? 0 : 1]?.[1].push(i);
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
  return combineRunners({ python: createPyodideRunner(opts.python), c: opts.enableC === false ? null : createCRunner(opts.c) });
}
