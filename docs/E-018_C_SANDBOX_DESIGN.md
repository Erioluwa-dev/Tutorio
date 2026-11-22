# E-018 — C in the sandbox: design note (phase 1)

Status: proposal for Architect review. No production code yet. A throwaway spike that backs every number below is in `spikes/e-018-c-sandbox/` (`bun install && node run.mjs`).

## 1. What we need

LAG-CSC103 is taught in C. C must run under the same guarantees as the Python sandbox (D-3, `packages/learning/src/sandbox.ts`):

- no network, no host filesystem writes, no child processes, empty environment;
- a timeout and an output cap;
- stdin (scanf) and an in-memory filesystem (fopen on a virtual file);
- dependencies pinned and integrity-checked at install, not committed as binaries;
- works on the production Next build (traced files, `check:sandbox-package`).

Consumers: G-010 (verify generated or extracted predict-the-output C questions: the program must print exactly the key) and T-003 (run student C code, compare output). E-021 (CSC106) will need Python and C side by side.

## 2. Options evaluated

All installs were done from the npm registry through the agent proxy. Times are on a 4-core container, Node 22.23, files warm in the page cache; "cold child" means a fresh `node --permission` process that loads the toolchain and compiles one program.

| Option | Version | Licence | Install size | Verdict |
|---|---|---|---|---|
| clang/LLVM as WASM (`@yowasp/clang`) + pure-JS WASI shim (`@bjorn3/browser_wasi_shim`) | 21.1.4-3 (release) / 22.0.0-git20695-13 (snapshot), shim 0.4.2 | ISC package, Apache-2.0 WITH LLVM-exception (LLVM); shim MIT OR Apache-2.0 | 98 MB (70 MB `llvm.core.wasm`, 29 MB resource tar with the wasi-libc sysroot) | **Recommended** |
| clang/LLVM as WASM, packaged as `@live-codes/clang-wasm` (over `@wasm-idle/llvm-core`) | 0.3.0, core 1.4.0 | MIT AND Apache-2.0 WITH LLVM-exception | 30 MB package, 84 MB unpacked | Works; **fallback** |
| picoc compiled to WASM (`picoc-js`) | 1.0.12 (2022) | MIT | 1.6 MB | Rejected: no stdin, no file I/O |
| JSCPP (C++ interpreter in JS) | 2.0.9 (2022) | MIT | 21 MB | Rejected: no struct, union, enum, malloc, FILE; timeout not honoured |
| TinyCC | none | n/a | n/a | No usable npm package: `tcc` and `node-tinycc` are native node-gyp bindings (not WASM, so they cannot be sandboxed this way); `@tcc-engine/*` is unrelated and BUSL-licensed; `wasm-clang` is unpublished; the `@wasmer/*` route fetches clang from the Wasmer registry at runtime (a host the proxy may block, and a runtime fetch we do not want) |
| `c-viz` (C parser and interpreter) | 0.1.2 | ISC | 1.3 MB | Not tried: a teaching visualiser for a subset of C, no libc story |

### 2.1 `@yowasp/clang` + WASI shim (recommended)

How it works: `runClang(["clang","--target=wasm32-wasip1", ...], {"main.c": source})` compiles and links entirely in WebAssembly, using an in-memory file tree (no disk writes, no subprocesses; the package patches around WASI's lack of `spawn` by parsing `clang -###`). The result is a `main.wasm`. We run that wasm ourselves under `@bjorn3/browser_wasi_shim`, a pure-JS WASI implementation whose filesystem is an in-memory `Map`. It never touches `node:wasi` or the host filesystem, so a program's `fopen` can only ever see the files we hand it.

Measured (spike, `run.mjs`):

- Cold child (spawn, load 98 MB of toolchain, compile, run): about 0.9 to 1.4 s on a quiet machine, up to 1.8 s on a busy one. The first compile in a process is about 1.0 s (it instantiates the 70 MB module); later compiles are 90 to 300 ms (-O0), about 360 ms at -O1.
- A batch of 10 small programs in one child: about 2.2 to 3.3 s total, so batching in one child is worth doing, exactly as the Python runner does.
- Program run time after compile: 1 to 10 ms for the test programs.
- Resident memory: 290 MB after the first compile, about 450 MB after several. The `--max-old-space-size=256` flag is fine: wasm memory is outside the JS heap.
- Install: `bun install` took under 1 s (cache warm), integrity comes from `bun.lock` (sha512 of the tarball).

Feature coverage (`programs/full.c`, `programs/abi.c`), all working: pointers and pointer arithmetic, structs, unions, enums, macros, bit operations, arrays, `malloc`/`free`, `string.h`, `ctype.h`, `math.h`, `qsort`, `printf` with width, precision, flags and `%zu`, `scanf` from stdin (including return values and EOF), `fopen`/`fprintf`/`fscanf`/`fgets`/`rewind` on `w`, `r` and `w+` files, preloaded files (`in.txt` seeded by us), `fopen` of a missing file returns NULL, exit codes. Compile errors come back as clang diagnostics (`main.c:1:21: error: expected expression`), which is useful feedback for a student.

Containment (all measured):

| Hazard | Result |
|---|---|
| Infinite loop (`for(;;){}`) | Runs forever; the parent's SIGKILL on timeout is the only stop, same as Python's `while True`. Must run in a child process. |
| Output flood | The stdout `Fd` we supply throws past the cap, which traps the program immediately (100 KB cap hit in 1 ms). |
| Runaway recursion | Traps (`Maximum call stack size exceeded`); stack is set to 1 MiB with `-Wl,-z,stack-size`. |
| Memory hog | `-Wl,--max-memory=64MiB` makes `malloc` return NULL; program sees `oom`. |
| Out-of-bounds write / null deref | An out-of-range write traps (`memory access out of bounds`). A null read is NOT a trap (wasm address 0 is valid memory; reads 0). Native C would crash; treat both as "unverifiable", see 6.2. |
| Network, host files, processes | A wasm module only has the WASI imports we give it; there is no socket call in the shim. The surrounding Node process runs with `--permission` (read access to the two package directories only, no writes, no child processes), `env: {}`, which is the Python layering. |

Permission model: works with narrow grants (`--allow-fs-read=<@yowasp/clang dir>/*`, `<shim dir>/*`, the worker file). It does not need `--allow-worker`, writes, or network. Note Node 22's permission model does not restrict network; Python relies on Pyodide having no sockets and C relies on wasm having none. As defence in depth the worker can delete `fetch`, `WebSocket` and friends after loading the compiler.

Gotchas found while building the spike (these will each be a line of production code or a test):

- The package prints download progress with `console.log`, which corrupts a stdout protocol. The worker must silence `console.*` before importing it.
- `exports` has no `./package.json` subpath, so `createRequire(...).resolve("@yowasp/clang/package.json")` throws. Resolve the entry (`gen/bundle.js`) and take its grandparent directory.
- Compiler stdout and stderr callbacks get a string unless `decodeASCII: false` is passed.
- A syntax error makes `runClang` throw `Exit`; diagnostics arrive through the stderr callback.
- libc output buffering: if the program traps, buffered stdout that was never flushed is lost (the same as a native crash when stdout is a pipe).

Next build: the child loads the toolchain by absolute file URL, outside the JS module graph, so Next must be told to trace it: add the `@yowasp/clang` and shim directories to `outputFileTracingIncludes` next to Pyodide's, and add `llvm.core.wasm` and `llvm-resources.tar` to the required list in `apps/web/scripts/check-sandbox-package.ts`. Size cost: about 100 MB more traced files (Pyodide is about 13 MB plus wheels). The deploy target is still undecided in `02_SYSTEM_ARCHITECTURE.md`; if it is a serverless platform with a 250 MB unzipped limit this is the main risk, and the answer would be to run the C sandbox on a worker instance or to split it into its own function.

### 2.2 `@live-codes/clang-wasm` (fallback)

Same family of idea (clang 22 compiled to wasm, wasi-libc sysroot, WASI shim in memory), packaged behind `createCompiler("c").run(code, stdin)`. Works under `--permission` with no extra flags. Measured: create 1.0 s, first compile 1.65 s, then 90 to 145 ms; about 4.4 s and 800 MB RSS for the whole short script (yowasp: 2.2 s, 450 MB). It runs the program in-process, so we would still add a child and a timeout, and file seeding or an output cap needs its lower-level `/toolchain` API (`runCommand` accepts `files` and `stdin`; a stdout cap is not offered). It is version 0.3.0 from a small publisher and downloads nothing at runtime in Node, but it bundles a second wrapper layer we would have to audit. Same clang, so C coverage is the same. Use it if `@yowasp/clang` becomes unavailable or its API breaks.

### 2.3 `picoc-js` (rejected)

Tested: printf (width, precision, flags), pointers, structs, unions, enums, macros, string.h, malloc all work. Dealbreakers: `scanf` never receives input (the program saw `n=0`, empty string), no usable file I/O (`fopen` is not wired to anything), only a callback with output (no stdin hook, no timeout hook, a synchronous interpreter so a loop needs a process kill), out-of-bounds reads return 0 instead of failing, and it is unmaintained since 2022. It also leaks `uncaughtException` listeners on every call.

### 2.4 JSCPP (rejected)

It is a C++ interpreter. Tested individually: printf, pointer arithmetic, string.h, bit operations, macros, `%d` scanf worked (`%s` did not read the word); `struct`, `union`, `enum`, `malloc` and `FILE` all failed to parse or resolve; int overflow and out-of-bounds are hard errors rather than C behaviour; `maxTimeout` did not stop `for(;;){}` (child had to be killed). CSC103 needs structs, unions, enums, files and dynamic allocation, so it cannot work.

## 3. Recommendation

Primary: `@yowasp/clang` pinned to the release build `21.1.4-3` (LLVM 21.1.4), with `@bjorn3/browser_wasi_shim` `0.4.2`, both as exact versions in `packages/learning/package.json`. Prefer the release over the git-snapshot `22.0.0-git20695-13` (published days ago) unless we need C23. Fallback: `@live-codes/clang-wasm` behind the same `runC` API. No interpreter is a viable fallback; if both are unavailable, C is unavailable and callers degrade (section 5).

Why this one: it is real clang and wasi-libc, so behaviour matches what students see in a C compiler (including diagnostics and `-Wall` warnings); the file system and stdin are ours; caps are enforced in host callbacks; install integrity is the lockfile hash, which is stronger than the SymPy wheels (those are hashed by our own list and fetched by a postinstall script). There is no postinstall fetch and no large committed binary.

## 4. API

New module `packages/learning/src/sandbox-c.ts`, next to `sandbox.ts`, sharing its child-process helpers (find node, resolve package directory, kill on timeout, retry once on infrastructure failure). Extract the shared parts into `sandbox-process.ts`; do not copy them.

```ts
export interface CProgram {
  source: string;
  stdin?: string;                    // fed to scanf/getchar, then EOF
  files?: Record<string, string>;    // preloaded virtual files in "/" (the program's cwd)
}
export interface CRunOptions {
  timeoutMs?: number;                // per program, default 3_000 (compile included for the first in a batch: see below)
  outputCap?: number;                // characters, default 100_000 (Python's cap is 200_000 across the batch)
}
export type CRunResult =
  | { ok: true; stdout: string; exitCode: number; files: Record<string, string>; warnings: string }
  | { ok: false; error: string; kind: "compile_error" | "trap" | "timeout" | "output_cap" | "unavailable"; diagnostics?: string };
export interface CRunner { run(programs: readonly CProgram[], options?: CRunOptions): Promise<CRunResult[]>; }
export function createCRunner(opts?: { clangDir?: string; loadMs?: number }): CRunner | null;
```

- Mirrors `createPyodideRunner`: returns `null` when Node or the toolchain is missing; same tick-batching into one child; same READY mark so a failure to start (infrastructure) is told apart from a program that ran (the program's fault); a batch timeout is retried one program at a time.
- One compile per program, always at `-O0` with `-Wall`, `-std=gnu17`, `--target=wasm32-wasip1`, `-Wl,--max-memory=64MiB`, `-Wl,-z,stack-size=1MiB`. `-O0` keeps results close to what a student's unoptimised build prints and avoids optimiser-dependent UB surprises.
- Timeouts: the Python runner uses a load window then 3 s per program. For C, the load window (about 1 to 2 s, allow 20 s on slow machines) covers the toolchain, then `3 s * programs.length + 1 s * programs.length` for compile and run. An infinite loop in one program of a batch kills the child, so the retry-one-by-one rule applies exactly as for Python.
- Files: `files` seeds the in-memory root; the result returns every file present afterwards (so a test can check that the program wrote `out.txt`). The root holds nothing else.
- Shared types: `ExecutionResult` in `@tutorio/core` stays `{ok, stdout} | {ok:false, error}`. The error string for a C failure reuses `SANDBOX_TIMEOUT_ERROR` / `SANDBOX_UNAVAILABLE_ERROR`; compile errors and traps are normal "error" results with a message the grader maps to the existing friendly note.

### 4.1 Making callers language-aware

Today `CodeExecutor.run(programs: string[])` and `CodeRunner.run(programs: string[])` are Python-only, and the schema has no language. Proposed minimum:

- core: `CodeExecutor.run(programs: readonly (string | { language: "python" | "c"; source: string; stdin?: string; files?: Record<string,string> })[])`, with a bare string meaning Python (no change for existing callers).
- `CodeRunner` in learning becomes a small router: `run` sends each program to the Python or C runner by `language`, preserves order. `Env.codeRunner` stays one field.
- Question data: `Question` gains optional `language` (default `"python"`) for `answer_type: "code"` and for generated `run_code`; `QuestionDraft` gains `run_language`. Optional `code_input` (stdin for the program) and `code_files`. This is a content-model change (migration, `04_DATA_MODEL.md`, generation schema); it needs an Architect decision, see section 8.

## 5. How G-010 and T-003 use it

G-010 (`confirmedByRunning` in `generation.ts`): for a draft with `run_language: "c"`, the runner compiles and runs `run_code`; the draft is kept only if the program compiled with no warnings in the reject set (6.2), exited 0, and its stdout equals the key by `gradeDeterministic`. Anything else drops the draft, as for Python. Prompt change: the planner already says "in Python unless the topic names another language"; the examiner prompt for run_code needs a C variant (complete `main`, `#include`s shown in the prompt, no `scanf` unless `code_input` is supplied, no reliance on `sizeof(long)`, pointer values or uninitialised data).

T-003 (`gradeAnswer`, `needs_execution`): the student's C source is run with the question's `code_input` and `code_files`; stdout is compared with `expected_answer` using the same rules as Python today. Mapping: `compile_error` -> `CODE_MESSAGES.error` (with the first diagnostic line shown to the student, as it comes from the student's own code); `trap` -> `CODE_MESSAGES.error`; `timeout`/`output_cap` -> `CODE_MESSAGES.timeout`; `unavailable` -> `insufficient_evidence` (no evidence, as today).

When C is unavailable: `createCRunner()` returns null or a run returns `unavailable`. G-010 then relies on the independent solve alone (the same degradation as Python today: `confirmedByRunning` returns `[]` when runner is null, and the existing code path keeps solve-only keys; confirm that C questions are not blocked outright). T-003 shows the existing "can't run code right now" note and records no evidence. This must be wired so a missing C toolchain never disables Python.

## 6. Risks and how they are handled

### 6.1 Target ABI differs from a student's machine
The runtime is wasm32 (ILP32): `sizeof(long) == 4`, `sizeof(void*) == 4`, `size_t` 4 bytes, `char` is signed (`(char)200` prints -56), `long double` 16 bytes. UNILAG students on 64-bit Linux see `long` = 8 and pointers = 8; on Windows `long` = 4. Struct padding for common cases matched (a `char,int,char` struct is 12). Questions whose answer depends on `sizeof(long)`, `sizeof` a pointer, `size_t` width or printed addresses cannot be verified by this runner. Plan: G-010 rejects drafts whose source mentions `sizeof` on `long`, `unsigned long`, `size_t`, pointer types or uses `%p`; T-003 student code is graded as run (a student asked to print `sizeof(long)` on a question keyed from the runner gets the runner's answer, so authored questions must avoid it; add a content lint). Document ILP32 as the course's reference platform in the question-authoring notes.

### 6.2 Undefined behaviour
Not all UB traps. Contained: out-of-range writes (trap), runaway recursion (trap), infinite loops (killed), memory exhaustion (NULL), output floods (cap). Not contained deterministically: uninitialised reads, null reads (return 0), signed overflow, `strcmp`'s sign magnitude, use-after-free. For G-010 a key from a program with such behaviour is not trustworthy. Compile with `-Wall -Wextra` and reject the draft when clang emits any of: `-Wuninitialized`, `-Wsometimes-uninitialized`, `-Warray-bounds`, `-Wformat*`, `-Wreturn-type`, `-Wunsequenced`, `-Wint-conversion`, `-Wimplicit-function-declaration`; also require exit code 0. Return the warning text in `warnings` so callers can apply the list. For T-003 warnings never fail a student; only the output is compared.

### 6.3 Package size and memory
About 100 MB added to the traced server files and roughly 450 MB resident per C child. Mitigations: at most one C child at a time (a small semaphore; Python is similar), `--max-old-space-size=256` for the JS heap, and batching. The deploy target must be checked (2.1).

### 6.4 Supply chain
`@yowasp/clang` is maintained by the YoWASP project; the package licence field says ISC but the README and bundled toolchain are Apache-2.0 WITH LLVM-exception (and the sysroot is wasi-libc: Apache-2.0 WITH LLVM-exception, MIT, CC0 parts). Pin exact versions; `bun.lock` records the tarball integrity. A version bump must re-run the C tests. A licence line goes into the dependency notes.

### 6.5 Release lag and API churn
The package has five versions in total; the newest is a git snapshot of LLVM 22. Pin the 21.1.4 release. `@live-codes/clang-wasm` is the fallback if the package is yanked.

### 6.6 Behavioural differences from gcc
wasi-libc, not glibc or MSVCRT. Observed: a run-time `strcmp("heap!","heap")` printed 33 (the byte difference) while `strcmp("a","c")` printed -1 (folded by the compiler at compile time); other libcs return other magnitudes. `rand()` sequences and `printf("%p")` values differ, and the locale is C. Questions should compare `strcmp` against 0 and never print it, and G-010 should apply a content lint for that.

## 7. Tests to write in phase 2

Real toolchain, batched per test to keep time down (target under 20 s total):

1. Available: `createCRunner()` is non-null.
2. Exact output, exit code, fresh state per program (batch of two; globals not shared).
3. Feature sweep: pointers, struct, union, enum, macro, bit ops, `string.h`, `malloc`, `printf` formatting.
4. stdin: `scanf` returns count; EOF handling; a program that reads past input.
5. Files: preloaded file is readable; program-written file is returned in `files`; missing file is NULL; nothing outside the in-memory root exists (`fopen("/etc/passwd")` is NULL, `fopen("../x")` is NULL).
6. Containment: infinite loop times out alone while the rest of the batch still runs; output flood stops at the cap with `output_cap`; runaway recursion and OOB write give `trap`; `malloc` bomb returns NULL; compile error gives `compile_error` with a diagnostic line and no run.
7. Isolation: with `env` probes (`getenv("DATABASE_URL")`, any `KEY`/`SECRET` name) returns NULL; no way to reach host files (the child's `--allow-fs-read` list contains only the toolchain, checked by reading `/home/.../.env.local` through the C program: NULL); no network (a C program cannot call sockets: link error or unresolved import, assert compile or run fails).
8. Failure to start: missing toolchain dir gives `unavailable` after a retry; a 1 ms load window gives `unavailable`, not `timeout` (mirrors the Pyodide tests).
9. Router: Python and C programs in one `CodeRunner.run`, order preserved; C unavailable does not disable Python.
10. Grading (T-003) in the real sandbox: correct, wrong output, compile error, endless loop, with `CODE_MESSAGES`.
11. G-010 unit tests with a fake runner: UB-warning reject list, ILP32 `sizeof` lint, `unavailable` falls back to the independent solve.
12. Packaging: extend `check:sandbox-package` to require `llvm.core.wasm` and `llvm-resources.tar` in the route trace and to run `printf` through C from the clean copy.

## 8. Decisions needed from the Architect before phase 2

1. Content model: add `language` (plus `code_input`, `code_files`) to `Question` and `run_language` to generation drafts? This needs a migration and a data-model doc change. Alternative: encode language in the `domain`/curriculum, which is less flexible for CSC106 (both languages).
2. Deploy target: is a 100 MB addition to the server trace acceptable, or should the C sandbox be a separate service/function?
3. Release `21.1.4-3` (recommended) or snapshot `22.0.0-git20695-13` (C23).
4. Reference platform for C questions: accept ILP32 and lint out `sizeof(long)`/pointers, or require a different approach for those questions (fall back to independent solve only).
5. Whether to surface compile diagnostics to students verbatim (helpful, but includes clang wording) or only a friendly note.

## 9. Phase 2 outline (for scoping)

1. Add exact-pinned dependencies to `packages/learning`; extract shared child-process helpers; write `sandbox-c.ts` and worker (about 250 lines, mostly the spike).
2. Language-aware `CodeExecutor`/`CodeRunner` router in core and learning; no behaviour change for Python.
3. Prompt and schema changes for C `run_code`; UB-warning and ABI lint in `generation.ts`.
4. T-003 mapping for compile errors and traps.
5. Next tracing and `check:sandbox-package`; docs (`02_SYSTEM_ARCHITECTURE.md` D-3 line, `11_INPUT_OUTPUT_AND_TOOLS.md`); tests above.
6. Delete `spikes/e-018-c-sandbox/`.
