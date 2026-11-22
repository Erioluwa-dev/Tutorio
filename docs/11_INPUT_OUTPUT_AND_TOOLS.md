# 11 — Input, Output and Tools

Planning doc. Tasks are T-001 to T-011 in `08_EXECUTION_PLAN.md` (Phase 3d) and `TASK_BOARD.json`.

## Why

ChatGPT and Claude let people type, attach files, send photos, talk, and hear replies, and their models call tools (search, code, files). Tutorio today takes typed answers only (multiple choice, short text, free text), and the runtime model reaches no tools: the gateway sends one system and one user string and gets strict JSON back. The code that does exist (the Pyodide sandbox, fact-card grounding, leak checks) is called by the orchestrator, not by the model.

We borrow the input and output channels, not the open chat.

## Rules

1. **The orchestrator calls tools, not the model**, for anything that affects grading or mastery. No model-driven tool loop in this phase.
2. **Everything becomes text before grading.** Photos, uploads and speech are converted, the student confirms where it matters, and the existing Evaluator grades text.
3. **Uploaded and transcribed content is untrusted data**, fenced in prompts like topic text is today (`07_SECURITY_PRIVACY.md`).
4. **No vendor model names outside the gateway config.** Capabilities (image input, streaming) are flags on gateway targets.
5. **Deterministic checks before LLM checks.** A maths or code answer that a tool can decide never goes to an LLM.

## Scope

| ID | What | Where |
|---|---|---|
| T-001 | Gateway: attachments (images, documents) in requests, capability flags per target, failover skips targets that lack a needed capability | `packages/ai` |
| T-002 | Maths checker tool: SymPy in the Pyodide sandbox; expression equivalence and units for exact-value answers | `packages/learning` sandbox, `packages/core` grading |
| T-003 | Run student code: code-editor answer type; student code runs in the sandbox and its output is compared with the key | sandbox, question form, grading |
| T-004 | Photo of handwritten working: upload on practice questions, `fast`-tier transcription, student confirms, rubric Evaluator grades; image not stored after transcription | gateway (T-001), learning service, question form |
| T-005 | Upload notes, syllabus, past papers: PDF, Word, photos into object storage; text extraction; map to concepts; retrieval over the student's own notes (Postgres vector/hybrid search) | db, learning, new upload screen |
| T-006 | Security and privacy rules for uploads, photos and voice | `07_SECURITY_PRIVACY.md` |
| T-007 | Voice input: microphone button on text answers using the browser's Web Speech API; transcript lands in the answer box for the student to edit; hidden where unsupported | web |
| T-008 | Read-aloud: play/stop control on teaching text and feedback using the browser's speech synthesis; reads prose, skips code blocks | web |
| T-009 | Stream teaching prose: gateway streaming; only prose fields of teaching replies stream to the screen; the full reply is still validated against its schema before it is saved or used | gateway, learning, teaching view |
| T-010 | Working and final answer: any valid method and any equivalent final answer is accepted; optional form requirements; several accepted answers and answer sets; step-by-step checking of the student's working | core grading, maths checker, question form |
| T-011 | Fetch the SymPy and mpmath wheels at install time, pinned and hash-checked, instead of committing them to git | `packages/learning` |

## Working and final answer (T-010)

There is no one way to solve a question. Grading looks at two things, separately:

- **Final answer.** Any mathematically equivalent form is correct by default ("2(x+1)" = "2x+2", "0.5" = "1/2"). A question may also accept several answers (`accepted_answers`) or an answer set ("x = 2 or x = -2", "{-2, 2}", order-insensitive), and equations are compared by meaning ("y = 2x + 1" = "2x - y + 1 = 0"). A question may ask for a form (`simplified`, `expanded`, `factored`, `exact` fraction or surd, `decimal` to n places or significant figures). An answer with the right value in the wrong form is `partially_correct` with a note ("right value; the question asks for the expanded form"), never `incorrect`.
- **Working.** The student can show working, one step per line. Each step is checked against the one before it with SymPy: expressions must stay equal, equations must keep the same solutions. No method is imposed; any valid path passes. The result is a per-step verdict (valid, invalid, could not check). Feedback names the first step that does not follow ("line 3 doesn't follow from line 2"), and the Error Analyzer receives it as evidence.
- **How they combine.** The final answer decides the outcome. Working never turns a correct final answer into an incorrect one. A wrong final answer with valid working up to one bad step gets targeted feedback on that step. Steps that cannot be checked are neutral. The mastery rules do not change; working validity is recorded on the attempt for later use.

## Order

- **Wave 1 (parallel, no shared files):** T-001 plus the gateway half of T-009; T-002 and T-003; T-007 and T-008. T-006 is written with the plan.
- **Wave 2 (after wave 1 merges):** T-010, the screen half of T-009, and T-005 with storage stubbed (an object-store interface with a local implementation; the Neon adapter waits for credentials) run in parallel; T-011 alongside. T-004 follows T-010, because a photo of working is transcribed into the T-010 working field.

## Not now

Live camera, open "ask anything" chat (the Socratic "Ask the tutor" panel, T-012, is scoped to the current concept instead), a model-driven tool-calling loop, web search or a research agent (Phase 3), image generation.

## Done means

### Consolidated migrations and deployment

Retain `0008_tricky_pete_wisdom` from the generation-quota fix. Input/output migrations follow as `0009_code_answer_type`, `0010_materials`, `0011_attempt_working`, and `0012_working_photo_reservations`. E-018 adds `question.language` (`python` default), `code_input` and `code_files` (migration `0017_question_language`; existing rows stay Python). Apply migrations before deploying the app. Migration 0012 backfills photo reservations once per existing transcription trace, including failed traces.

Uploads reserve a file slot and the original byte count atomically under a user-row lock before storage or model work. Photos reserve a separate daily allowance before the gateway call. Reservations survive failures, file deletion and missing telemetry, and expire exactly 24 hours later. No database lock spans an external request.

`bun run --cwd apps/web build` checks the pinned wheels before building. Next explicitly traces the Pyodide runtime and wheel files into every route, and the C toolchain (about 98 MB) only into the routes that run code (`C_ROUTES` in `apps/web/next.config.ts`: the learning session, course creation and the dashboard). After building, run `bun run --cwd apps/web check:sandbox-package`: it checks that those routes carry the C toolchain and others do not, prints the traced size, copies the learning route's traced files into a clean temporary package and checks Python and C execution, host-bridge blocking, path-free compiler diagnostics and SymPy equivalence. Configure production object storage separately; a build does not verify a live bucket or AI provider.

### C sandbox (E-018)

UNILAG's LAG-CSC103 is taught in C, so the sandbox runs C as well as Python, under the same guarantees: no network, no host file writes, no child processes, an empty environment, a timeout and an output cap, stdin for `scanf`, and an in-memory file system for `fopen`. CSC106 (E-021) will use both languages.

**Mechanism.** `@yowasp/clang` 21.1.4-3 (clang and lld compiled to WebAssembly, with a wasi-libc sysroot) compiles each program to `wasm32-wasip1` in a child Node process. The program runs under `@bjorn3/browser_wasi_shim` 0.4.2, a pure-JavaScript WASI implementation whose file system is an in-memory map; it never touches `node:wasi` or the host disk. Both packages are exact-pinned, and install integrity is the lockfile's tarball hash (no postinstall fetch, no committed binary; the SymPy wheels are different because they come from a CDN). Alternatives tried and rejected: `picoc-js` (no stdin, no file I/O), JSCPP (no struct, union, enum, malloc or FILE; its timeout did not stop a loop), TinyCC (no usable npm package). The documented fallback is `@live-codes/clang-wasm` (the same clang behind a different wrapper, slower and about 800 MB resident), to be used if the primary package becomes unavailable.

**Layers.** The program is WebAssembly with only WASI imports (no sockets, no host files, no processes); stdout is capped in the host callback; memory is capped at link time (`--max-memory`, 64 MiB) and the stack is 1 MiB; the child runs under Node's permission model (read access to the two packages only, no writes, no child processes) with an empty environment and `fetch`, `WebSocket` and similar removed; the parent kills it on a timeout (an infinite loop cannot be interrupted from inside) and runs the remaining programs in a fresh child. Defaults: load 20 s, compile 10 s and run 3 s per program, output cap 200,000 characters, all configurable (`C_SANDBOX_*` in `.env.example`).

**Interface.** `createCodeRunner()` (`packages/learning/src/code-runner.ts`) is the one `CodeRunner` that callers see. It routes each program by language to `createPyodideRunner()` or `createCRunner()` and keeps result order. A program is a bare string (Python) or `{ language, source, stdin?, files? }`; a result carries `stdout`, `exitCode`, `files` and `warnings`, or an error with path-free `diagnostics`. A separate sandbox service could replace either runner, or the router, without touching a caller. The C toolchain loads lazily, only when a C program arrives. Each `run` call gets its own child, so nothing is shared between users; the programs of one call (for example the drafts of one generated concept) share only the child process. At most 2 C children run at once (`C_SANDBOX_CONCURRENCY`); further calls queue, and a call that waits past `C_SANDBOX_QUEUE_TIMEOUT_MS` reports the sandbox as unavailable.

**Questions and grading.** A `code` question has a `language`, an optional `code_input` and optional `code_files`. T-003 runs the student's source with them and compares stdout with `expected_answer` as for Python. A compile failure is graded incorrect, and the student sees a friendly one-line summary plus the compiler's first three errors as `line N: message`, with file paths removed and each capped at 160 characters; no internal path or stack trace is ever shown. A killed run (loop, output flood) gets the timeout note, a crash the generic error note.

**Generated questions (G-010).** A draft carries `run_language`. A C draft is kept as `computed` only when its program compiles, exits 0, prints exactly the key, and clang reports none of the warnings that mean undefined or implementation-defined behaviour (uninitialised use, array bounds, format strings, return type, unsequenced modification, integer or shift overflow and similar). The reference platform is wasm32 (ILP32: `long`, pointers and `size_t` are 4 bytes; plain `char` is signed), so a draft whose output depends on `sizeof` of long, size_t or a pointer, an address (`%p`), `LONG_MAX`-style limits, char signedness, time, randomness or input is dropped before it is run and counted as `platformDependent`: a key from this runner would not hold on a student's machine and a model's solve cannot settle it (other key sources are E-006).

**When C is unavailable.** If Node is missing, the runner is absent (`supports("c")` is false); if the toolchain is missing on disk or fails to start twice, or a call waits too long in the queue, a run reports the sandbox unavailable and that draft is treated as not run. Either way generated C questions fall back to the independent solve, exactly as Python questions do, and a student's C run says it could not be run and records no evidence. A missing C toolchain never disables Python.

**Tests.** `sandbox-c.test.ts` (real clang in a real child: features, stdin and EOF, virtual files, containment of loops, floods, recursion, out-of-bounds writes and memory bombs, isolation, compile diagnostics, start failures, the concurrency cap and queue timeout), `code-runner.test.ts` (routing and fallbacks), `c-checks.test.ts` (the platform lint, warning filter and diagnostics formatting), the C cases in `generation.test.ts`, and the packaged smoke test in `check:sandbox-package`.

Each task meets the Definition of Done in `08_EXECUTION_PLAN.md`: tests at the right level, failure paths handled (unsupported browser, provider without the capability, sandbox timeout, oversized upload), and `bun run typecheck`, `bun run lint` and `bun run test` green.
