# 11 — Input, Output and Tools

Planning doc. Tasks are T-001 to T-009 in `08_EXECUTION_PLAN.md` (Phase 3d) and `TASK_BOARD.json`.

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

## Order

- **Wave 1 (parallel, no shared files):** T-001 plus the gateway half of T-009; T-002 and T-003; T-007 and T-008. T-006 is written with the plan.
- **Wave 2 (after wave 1 merges):** T-004 (needs T-001), the screen half of T-009, then T-005.

## Not now

Live camera, open "ask anything" chat (waits for Socratic mode), a model-driven tool-calling loop, web search or a research agent (Phase 3), image generation.

## Done means

Each task meets the Definition of Done in `08_EXECUTION_PLAN.md`: tests at the right level, failure paths handled (unsupported browser, provider without the capability, sandbox timeout, oversized upload), and `bun run typecheck`, `bun run lint` and `bun run test` green.
