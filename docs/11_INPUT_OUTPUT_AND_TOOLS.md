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

Retain `0008_tricky_pete_wisdom` from the generation-quota fix. Input/output migrations follow as `0009_code_answer_type`, `0010_materials`, `0011_attempt_working`, and `0012_working_photo_reservations`. Apply migrations before deploying the app. Migration 0012 backfills photo reservations once per existing transcription trace, including failed traces.

Uploads reserve a file slot and the original byte count atomically under a user-row lock before storage or model work. Photos reserve a separate daily allowance before the gateway call. Reservations survive failures, file deletion and missing telemetry, and expire exactly 24 hours later. No database lock spans an external request.

`bun run --cwd apps/web build` checks the pinned wheels before building. Next explicitly traces the Pyodide runtime and wheel files. After building, run `bun run --cwd apps/web check:sandbox-package`: it copies the learning route's traced files into a clean temporary package and checks Python execution, host-bridge blocking and SymPy equivalence. Configure production object storage separately; a build does not verify a live bucket or AI provider.

Each task meets the Definition of Done in `08_EXECUTION_PLAN.md`: tests at the right level, failure paths handled (unsupported browser, provider without the capability, sandbox timeout, oversized upload), and `bun run typecheck`, `bun run lint` and `bun run test` green.
