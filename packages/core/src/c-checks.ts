// Pure helpers for C in the sandbox (E-018): what makes a program's output unsafe to treat as a verified key,
// and how compiler output is shown to a student. No execution happens here; the runner is in the learning package.
//
// The reference platform is wasm32 (ILP32): `long`, pointers and `size_t` are 4 bytes and `char` is signed. A
// student's machine may differ (LP64 Linux has 8-byte `long` and pointers; ARM `char` is unsigned), so a key that
// depends on those cannot be verified by running the program once.

/** Source with comments and string/char literals blanked out, so keywords inside them are not matched. Layout is kept. */
function codeOnly(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*|"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'/g, (m) => (m.startsWith("/") ? " ".repeat(m.length) : m.charAt(0) + " ".repeat(Math.max(0, m.length - 2)) + m.charAt(0)));
}

interface Rule {
  reason: string;
  test: (code: string, raw: string) => boolean;
}

const SIZEOF_TYPE_DEPENDENT = /\bsizeof\s*\(\s*(?:(?:unsigned|signed|const|volatile)\s+)*(?:long(?!\s+long\b)(?:\s+(?:int|double))?|size_t|ssize_t|ptrdiff_t|intptr_t|uintptr_t|intmax_t|uintmax_t|wchar_t|time_t|off_t|ptr\w*)\s*\)/;
const SIZEOF_POINTER = /\bsizeof\s*\(\s*(?:(?:struct|union|enum|const|volatile|unsigned|signed)\s+)*\w+(?:\s+\w+)*\s*\*[\s*]*\)/;
const LIMIT_MACROS = /\b(?:LONG_MAX|LONG_MIN|ULONG_MAX|SIZE_MAX|SSIZE_MAX|PTRDIFF_MAX|PTRDIFF_MIN|INTPTR_MAX|INTPTR_MIN|UINTPTR_MAX|INTMAX_MAX|UINTMAX_MAX|CHAR_MIN|CHAR_MAX|WCHAR_MAX|WCHAR_MIN)\b/;
const NONDETERMINISTIC_CALLS = /\b(?:rand|srand|random|srandom|time|clock|getenv|getpid|gettimeofday|clock_gettime|localtime|gmtime|mktime|difftime|setlocale)\s*\(/;
const READS_INPUT = /\b(?:scanf|fscanf\s*\(\s*stdin|gets|getchar|getc\s*\(\s*stdin|fgets\s*\([^)]*\bstdin\b|fgetc\s*\(\s*stdin|read)\s*\(/;

// A char given a value outside 0..127 behaves differently when plain `char` is unsigned.
function charOutOfRange(code: string): boolean {
  const cast = /\(\s*(?:signed\s+)?char\s*\)\s*(-?\d+)/g;
  const decl = /\bchar\s+\w+\s*(?:\[\s*\w*\s*\])?\s*=\s*(-?\d+)\s*[;,]/g;
  for (const re of [cast, decl]) {
    for (const m of code.matchAll(re)) {
      const n = Number(m[1]);
      if (n < 0 || n > 127) return true;
    }
  }
  return false;
}

const RULES: readonly Rule[] = [
  { reason: "output depends on the size of long, size_t or another platform-sized type", test: (c) => SIZEOF_TYPE_DEPENDENT.test(c) },
  { reason: "output depends on the size of a pointer", test: (c) => SIZEOF_POINTER.test(c) },
  { reason: "prints or depends on a pointer address", test: (_c, raw) => /%[-+ #0]*\d*(?:\.\d+)?p/.test(raw) || /\(\s*(?:u?intptr_t|long|unsigned long|size_t)\s*\)\s*&/.test(raw) },
  { reason: "uses a platform-sized limit (LONG_MAX, SIZE_MAX, CHAR_MAX and similar)", test: (c) => LIMIT_MACROS.test(c) },
  { reason: "depends on whether plain char is signed", test: (c, raw) => charOutOfRange(c) || /'\\(?:x[89a-fA-F][0-9a-fA-F]|[23][0-7]{2})'/.test(raw) },
  { reason: "uses time, randomness or the environment", test: (c) => NONDETERMINISTIC_CALLS.test(c) },
  { reason: "reads standard input, but the question supplies none", test: (c) => READS_INPUT.test(c) },
];

/**
 * Reasons a C program's output cannot be trusted as a verified key because it depends on the platform or on
 * things the sandbox cannot pin down. Lexical, so it is a floor, not a proof; clang warnings catch more
 * (`unsafeWarnings`). Empty means nothing suspicious was found.
 */
export function cPlatformProblems(source: string): string[] {
  const code = codeOnly(source);
  return RULES.filter((r) => r.test(code, source)).map((r) => r.reason);
}

/** Warnings that mean the program's behaviour is undefined or implementation-defined, so its output is no key. */
const UNSAFE_WARNING =
  /\[-W(?:uninitialized|sometimes-uninitialized|conditional-uninitialized|array-bounds(?:-pointer-arithmetic)?|format[\w-]*|return-type|return-stack-address|unsequenced|int-conversion|int-to-pointer-cast|pointer-to-int-cast|incompatible-pointer-types[\w-]*|implicit-function-declaration|implicit-int|shift-count-negative|shift-count-overflow|shift-negative-value|shift-overflow|integer-overflow|division-by-zero|sizeof-pointer-div|sizeof-array-decay|sizeof-array-argument|sizeof-pointer-memaccess|varargs|null-dereference|dangling[\w-]*|stack-address|infinite-recursion|absolute-value|string-plus-int|memset-transposed-args|undefined-\w+)\]/;

/** The warnings in compiler output that disqualify a program from verifying a key (empty when there are none). */
export function unsafeWarnings(diagnostics: string): string[] {
  return diagnostics
    .split("\n")
    .filter((line) => /\bwarning:/.test(line) && UNSAFE_WARNING.test(line))
    .map(stripPaths);
}

/** Absolute and relative paths in a message become their file name, so no internal path reaches a student. */
function stripPaths(text: string): string {
  return text.replace(/(?<![\w)\]])(?:[A-Za-z]:|\.{1,2})?[\\/](?:[\w.@~+-]+[\\/])*([\w.@~+-]+)/g, (_m, file: string) => file);
}

const DIAGNOSTIC = /^(?:[^\s:]+[\\/])*[^\s:]*?(?:\.[a-z]+)?:(\d+):(?:\d+:)?\s*(?:fatal error|error):\s*(.*)$/;
const LINKER = /^(?:wasm-ld|ld|clang[\w-]*):\s*error:\s*(.*)$/;
const MAX_DIAGNOSTIC_CHARS = 160;
export const MAX_DIAGNOSTICS = 3;

/**
 * The compiler's errors for a student: at most three, as `line N: message` with file paths removed and each
 * capped in length. Warnings, notes, source excerpts and caret lines are dropped.
 */
export function formatDiagnostics(raw: string, limit: number = MAX_DIAGNOSTICS): string[] {
  const out: string[] = [];
  for (const line of raw.replace(/\u001b\[[0-9;]*m/g, "").split("\n")) {
    const compiler = DIAGNOSTIC.exec(line);
    const linker = compiler === null ? LINKER.exec(line) : null;
    const text = compiler !== null ? `line ${compiler[1] ?? "?"}: ${compiler[2] ?? ""}` : linker !== null ? (linker[1] ?? "") : null;
    if (text === null) continue;
    const clean = stripPaths(text).trim();
    out.push(clean.length > MAX_DIAGNOSTIC_CHARS ? `${clean.slice(0, MAX_DIAGNOSTIC_CHARS - 1)}…` : clean);
    if (out.length >= limit) break;
  }
  return out;
}
