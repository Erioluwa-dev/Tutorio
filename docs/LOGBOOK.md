# Logbook

A dated record of what was done, in order, and why. Each entry gives the situation, the action, the reasoning and what it cost or risked. Decisions are numbered (D-L1, D-L2, …) so later docs can point at them. Task ids refer to `08_EXECUTION_PLAN.md`.

Session of 2026-10-10. Starting point: `main` at `d000c27`, the generation benchmark harness (G-009) built but never successfully run against real models.

## Summary of decisions

| Id | Decision | Why, in one line |
|---|---|---|
| D-L1 | Per-test timeout of 60 s and a 20 s sandbox load budget | The suite ran on a slow machine; PGlite setup takes 6 to 15 s per database |
| D-L2 | Split models by role: flash-lite for volume, 3.8-flash for planning only | `gemini-3.8-flash` was erratic (88 s to 123 s per call) and rate limited |
| D-L3 | Pace the benchmark 60 s between requests | The free tier limits requests per minute, not per day |
| D-L4 | Add flash-lite as a last-resort planner target | A single target taking a 429 took the whole tier down |
| D-L5 | MASTERED needs one independent correct answer 7+ days after PROFICIENT | The data model already specified it; it was only switched off |
| D-L6 | REGRESSED needs two incorrect answers in a row, review or not | A single miss may be a slip or a wrong key |
| D-L7 | Review gaps of 7, 21, 60 days | The first gap is from the data model; the rest are a starting guess to tune |
| D-L8 | Notes are per-concept summaries plus export, written by the Teacher on request, after spaced review | Scope set by the owner; grounded in verified material |
| D-L9 | Structural rules reject malformed drafts before any model sees them | The review found duplicates, bad ids and stray markup that a rule catches for free |
| D-L10 | Maths keys are recomputed by a hidden solution program run in the sandbox | Four wrong keys were arithmetic slips |
| D-L11 | A different model family (DeepSeek V4 Flash) is the independent Solver | Same-family checking repeated the Examiner's mistakes |
| D-L12 | Maths answers need both the program and the Solver to agree | Wrong keys were found that their own programs had confirmed |
| D-L13 | Token and call budgets per course, output caps per model | Bound cost and stop a retrying course |
| D-L14 | No human-verified claim from a model review | The review of 408 keys was done by a model; a person must sample it |
| D-L15 | Close audited user-flow and database blockers before broadening scope | Core learning works, but several entry, recovery and review gaps block a reliable release |

## Entries

### 1. Pull and overview
**Situation.** The owner asked for a pull from `main` and an overview against `docs/PROGRESS.md`.
**Action.** `main` was already up to date. Read PROGRESS, the task board and the git log, and counted files and tests per package.
**Finding.** The foundation, learning loop and open-topic generation were built. The first benchmark run (2026-10-09) had failed every gate. Two items in PROGRESS contradicted the code: sandboxed execution and LLM-generated questions were listed as post-MVP but already existed as G-010 and G-003.
**Why it matters.** The benchmark gates G-009, which gates enabling more domains.

### 2. Why the first benchmark failed
**Situation.** Every request ended in `generation_failed`; after the first, they failed in 0.0 s.
**Action.** Called the Examiner once against real Gemini with logging.
**Finding.** On the `standard` tier the 30 s timeout expired twice (the model needed about 88 s for a 2.8k-token reply). Three timeouts open the circuit breaker for that model, and `standard` and `reasoning` shared `gemini-3.8-flash`, so every later call was refused instantly. The benchmark report never recorded the underlying error.
**Change.** Raised the standard and reasoning timeouts (120 s and 150 s) and fixed the two PROGRESS contradictions.
**Reasoning.** Fix the cause that is certain (timeouts) before changing models.

### 3. Pivot discussion
**Situation.** The owner pasted an "Adaptive AI Learning System" design document and proposed pivoting to it.
**Action.** Compared it with the PRD, architecture, data model and what is built.
**Decision.** No pivot. The pasted design and Tutorio describe the same system: externalised student state, policy decides the next action, evidence-based mastery, item bank, misconception model, prerequisite graph. Tutorio is ahead on grading rigour, generation verification and the gateway.
**What was taken from it.** Spaced review and decay, a calibration intervention, and a pre/post learning-gain study as the real proof of the thesis.
**What was declined.** Neo4j, pgvector and a workflow engine (a graph of a few dozen concepts fits Postgres), and cross-domain transfer for now (it needs a second stable subject and a way to measure it).
**Agreed order.** Finish the benchmark and key review, add spaced review, then run a small pre/post study with real students; cross-domain and new subjects after.

### 4. The slow tests were the machine, not Postgres or quota
**Situation.** Three tests in `learning` failed, also without our changes.
**Finding.** The tests use an in-process database (PGlite), not a server, and no network. Building one takes 6 to 15 s on this machine against bun's 5 s default timeout. The sandbox test failed because three parallel Pyodide loads exceeded the 5 s load budget.
**Change (D-L1).** `bun test --timeout 60000` in `packages/learning`, and the sandbox load budget raised from 5 s to 20 s.
**Result.** 53 of 53 pass.

### 5. Model split by role
**Situation.** A trivial 13-token reply took 123 s on `gemini-3.8-flash`; the same Examiner call took 7 s on `gemini-3.5-flash-lite`.
**Decision (D-L2).** The `standard` tier (Examiner, Solver, Teacher, Evaluator) starts on flash-lite; 3.8-flash is its fallback and the planner/escalation model. Benchmark errors are now recorded per role and model.
**Result.** Run 2: 9 of 16 requests built, then the planner took a 503 and two 429s, which opened the breaker.

### 6. Rate limits and the planner
**Situation.** Run 3 got worse: both Gemini models returned 429.
**Finding.** A later plain call worked, so it is a per-minute limit; a course fires many calls at once.
**Decisions.** D-L4: flash-lite as the last target of the reasoning tier. D-L3: a 60 s pause between benchmark requests (benchmark only; the gateway still fails over on 429 without retry because a test pins that, and changing it is a separate decision).
**Result.** Paced run: 16 of 16 built, 4 of 4 refusals correct, 95% of keyed drafts verified. The 19 planner 429s all fell back to flash-lite.

### 7. Reviewing the answer keys
**Situation.** The G-009 gate needs a human key review of 946 rows.
**Action.** 408 keyed rows were reviewed by Claude (maths worked by hand, programming read, 36 code-verified rows re-run). The result is in `review.model.csv`; `review.csv` was left blank.
**Result.** 8 wrong keys (2.2%), 16 unclear questions. Four of the wrong keys were arithmetic slips in multi-step algebra; two were conceptual (binary search); one was a SQL fact; one was an incoherent question.
**Decision (D-L14).** This is a model review, not a human one. It passes the 95% gate on its own terms but must not be recorded as the human review. A person should check the flagged rows and a random sample.
**Why the failures mattered.** Every wrong key had been "verified" by the independent solve. A model re-solving a model's problem repeats its mistakes.

### 8. Scope: spaced review, then notes
**Decisions.** D-L8: notes are per-concept summaries and an export, written by the Teacher when a student asks, after spaced review. D-L6: REGRESSED after two incorrect answers, not one.
**Note.** The engine already regressed after two consecutive incorrect answers; the data model's phrase "or a failed delayed review" was clarified to match.

### 9. Spaced review (G-012)
**Built.** `reviewSchedule` and `nextReviewAt` in core; MASTERED from a delayed independent correct answer; a `review` next-action that comes before new material; `next_review_at` written on every evaluation (a passed review keeps the state MASTERED, so it produces no state-change event); due concepts are only offered if an unseen practice question remains.
**Decisions.** D-L5 (rule), D-L7 (gaps), and the schedule restarts from the recovery after a regression.
**Tests.** Seven core tests, plus an integration test against a real database that takes a student from PROFICIENT to due to MASTERED.
**Not built.** Screens (G-013).

### 10. Structural rules (G-011, layer 1)
**Decision (D-L9).** Reject, before any model sees the draft: option ids that are not a, b, c, d in order; stray `code>` markup; "Wait," style second thoughts in a prompt. Existing rules already caught duplicate options.
**Why not broader.** An HTML-tag rule would reject legitimate questions about generics and markup, so only the observed `code` tag is matched.

### 11. Computed maths answers (G-011, layer 2)
**Decision (D-L10).** The Examiner now writes a short Python program that recomputes each maths key (fractions allowed, standard library only), run in the existing sandbox. A program that just prints a literal is refused.
**Reasoning.** It reuses the sandbox built for G-010 and needs no new dependency.

### 12. A different model for the Solver (G-011, layer 3)
**Situation.** The owner supplied a CleanAPIs key and asked for DeepSeek V4 Flash as the Solver.
**Action.** Read the provider docs at the owner's link. It is an OpenAI-style API at `https://cleanapis.com/v1/chat/completions` that supports `json_object` but not `json_schema`, and its docs do not list the model, so the id `deepseek-v4-flash-0731` was confirmed with a live call. The key went only into the untracked `.env.local`.
**Change (D-L11).** A `cleanapis` provider (schema placed in the system prompt) and a new `verifier` tier (DeepSeek first, flash-lite as fallback), used only by the Solver.

### 13. Budget limits (D-L13)
**Change.** Per course: 250,000 tokens and 40 model calls (a typical course used about 20 calls), enforced where agents are called, so a course that retries stops and fails cleanly. Output caps per model (Examiner 8,000 tokens, Solver 4,000). The benchmark report adds tokens per course and per kept question and how many courses hit the limit.
**Status.** The numbers are first guesses; they should be tightened from measured usage.

### 14. What the second run showed, and the correction (D-L12)
**Run 2 results.** 15 of 16 built, 63% of keys code-verified, 18,572 tokens per course, 716 per kept question, no course hit a limit. One failure (quadratics by factoring) is undiagnosed.
**Review of the new run.** 6 wrong keys of 348 (1.7%), five of them maths keys that passed the code check, because one model wrote both the key and the program.
**Solver comparison** on 14 known-wrong and 60 correct keys:

| Model | Wrong keys caught | Correct keys rejected |
|---|---|---|
| DeepSeek V4 Flash 0731 | 11 of 14 | 2 of 60 |
| Gemini 3.5 Flash Lite | 1 of 14 | 0 of 60 |
| Gemini 3.8 Flash | not measurable (all calls rate limited) | |

**Decision (D-L12).** Maths answers must pass both the computed check and the DeepSeek solve. Previously the Solver was skipped for code-verified questions.
**Test.** A key confirmed by its program but contradicted by the Solver is dropped.

### 15. Third run: the final pipeline
**Run.** The paced benchmark with every layer on (structural rules, computed maths answers, DeepSeek Solver on all maths answers, budgets).
**Result.** All automatic gates pass: 100% of supported requests built, 100% domain accuracy, 100% correct refusals, 94% of keyed drafts verified, 7.9 questions per concept. Cost 24,838 tokens per course and 870 per kept question; no course reached the 250,000-token limit. Build time 29.6 s median, 69.5 s p90. Equivalent wordings reused one course in 1 of 2 pairs (earlier runs: 2 of 2; not investigated).
**Provider noise.** 22 planner 429s on `gemini-3.8-flash` (all covered by the fallback); DeepSeek had 3 network failures and 1 invalid reply (all covered).
**Key quality.** A spot-check of the hardest maths courses (systems, derivatives, quadratics, linear equations; about 110 rows) found no wrong keys, against five wrong maths keys in comparable rows of run 2. The 167 conceptual (Solver-only) questions were not reviewed in this run, so this is a spot-check and not a full review.
**Tests.** 201 passing (ai 13, core 90, content 7, db 20, learning 57, web 14); typecheck and lint clean.

### 16. Docs and release
README rewritten for the current state; PROGRESS, plan, task board, data model and PRD updated for G-011 to G-013 and N-001. Committed and pushed to `main` at the owner's explicit request, after confirming the branch.

### 17. Study notes shipped (N-001)
**Built.** Students can request grounded per-concept study notes with deterministic SVG visuals and export. Notes use verified course material and misconception data, are persisted, and have generation/leak checks.
**Status.** N-001 is complete. G-013 (due-review screens) remains open; study notes do not depend on those screens.

## Open items

- A human must sample the key review (flagged rows plus a random 30).
- Gemini 3.8 Flash could not be assessed; a better Gemini quota would remove the constant fallback.
- Review screens (G-013), then the pre/post study.
- Student-behaviour flagging and a report-question button (G-011, post-launch).
- Free-text rubrics were not reviewed.
- The gateway does not retry on 429; decide whether it should.
- Rotate the CleanAPIs key, which appeared in a chat.

### 18. Audit remediation and PR preparation (2026-10-18)
**Situation.** The owner asked to build and fix the feature gaps from the current status audit.
**Change.** Added an always-available `/courses/new` path, a course overview page, current due-review discovery on the dashboard, and a Continue action for ungradable answers. Added hint/reteach leak checks for number words and narrow numeric ranges, including authored and rubric-based free-text hints. Fallback notes are now stored and shown after provider failure, and cached note evidence refreshes when read. Added a retryable app error screen and corrected date and answer-length validation; dashboard recommendations now resolve their originating course where possible.
**Database.** Tested the existing study-notes migration on Neon `dev`, then applied it to the configured `production` branch. The read-only database audit now passes for all 26 mapped tables, and the curriculum check still matches the source.
**Checks.** Learning and web typecheck/lint passed; `git diff --check` passed. The test suite and browser flow were not rerun after these code changes.
**Remaining.** Due-review entries start a targeted regular learning session; a dedicated review mode and review-specific question selection remain open. Human answer-key/rubric review and final learning-quality/security gates remain required. Generation still runs synchronously without a resumable progress screen.

### 19. PR review fixes, evidence, and final validation (2026-10-19)
**Changes.** Fixed compound spoken-number leaks and narrow word ranges, including standalone forms such as “twelve hundred,” while preserving ordinary “one step” wording and whole-sequence protection for multi-line answers. Successful reteach feedback may explain the correct answer after grading. Stored fallback notes now retry generation on the next ordinary request when quota permits. Course details use a scoped `getCourseProgress` query, and the course/error pages no longer create nested main landmarks. Added regression coverage for the affected checks, fallback retries, course ownership, recommendation course IDs, and positive due-review discovery.

**Evidence.** Published the original audit JSON/screenshots with explicit dates and remediation notes. The database JSON reflects the post-migration 26-table pass; the browser/runtime captures remain historical smoke evidence. Moved manual reproduction scripts into their typed package source trees, and documented their configured resources, temporary-account cleanup, and generated outputs in `AUDIT_REPRODUCTION.md`.

**Build.** The final production build passed. Turbopack's recommended annotations exclude the host's Node executable lookup from bundle tracing, removing both original whole-project tracing warnings. This changes bundler analysis while preserving the runtime lookup. The restricted sandbox's module-resolution failure and successful unrestricted retry are recorded in the validation JSON.

**Validation.** All 486 tests passed: core 169, AI 13, content 92, database 30, learning 158, web 24. `PR_VALIDATION_2026-10-19.json` records repository-wide typecheck/lint, all workspace test files, and the production web build with exit codes and durations. Learning files run in separate processes with an outer hard limit; no file timed out. No real provider calls, browser accounts, production migrations, or real Postgres concurrency tests are part of this automated validation.

**Review and scope.** Claude reviewed the application changes and the final spoken-number adjustment with no blocking findings. H-011 is complete and the execution plan/task board agree. Human curriculum/rubric review, dedicated review mode, and the broader release/product roadmap remain explicit follow-up work.

### 20. Review follow-up (2026-10-20)
**Corrections.** The merged audit described note-evidence freshness and answer validation as resolved, but public note reads/export still returned stored evidence and the action accepted 5,000 characters. Notes now refresh evidence on reads, cached requests and exports without rewriting their generated content or timestamp. Counted evidence excludes unverified attempts. Answers are limited to 4,000 characters consistently.

**Generation quota.** A persistent attempt ledger replaces successful-curriculum counting for admission. A short transaction locks the user row, checks the rolling 24-hour attempt count, and reserves capacity before any provider call. Failures, refusals and planner-canonicalized requests consume capacity; a known alias reuses content without provider work or a reservation. Migration 0008 adds the ledger and backfills existing generated curricula to preserve their usage during upgrades. Apply this migration before deploying the new application code.

**Completion.** An ended session only says "Course complete" when all concepts are proficient or mastered. Other sessions explicitly retain their remaining practice needs. The shared header no longer claims every concept was covered, and dashboard pause labels match persisted uppercase statuses.

**Regression coverage.** Tests cover note freshness across all public paths, unverified evidence, failed/refused generation, concurrent reservations across service instances, expiry/user isolation, legacy usage backfill, completion claims and answer-length boundaries. Database tests now allow 60 seconds per test, matching the learning package, so real-Postgres database creation/migration is not constrained by Bun's five-second default.

**Postgres fixture correction.** Real concurrent connections exposed a fixed-order assumption in the template-generation test's scripted solver replies. Parallel concepts can interleave two-question template checks and single-question transfer checks. The fixture now supplies enough keys for either call order; the complete generation test file passes on real Postgres. This changes test data, not generation policy.

**Validation.** Repository-wide typecheck/lint and the production build pass. The isolated real-Postgres workspace run passed 496 tests and exposed the fixture issue above; the corrected complete generation file then passed 18 tests, giving final coverage of 497 unique passing tests across 41 files with no unresolved failures. Selected PGlite regressions passed 37 tests. `REVIEW_VALIDATION_2026-10-20.json` preserves commands, results, rerun scope and migration checks. No live provider calls, browser traversal or production migration were performed.

### 21. Phase 3e: the loop on screen, review sessions, close-out (2026-11-08)
**Why.** The loop worked but much of it was not visible: no designed start/generating/failure states, a thin dashboard, review entries that only started ordinary sessions, and no way for a student to say a question is wrong. The MVP decision (O-006 to O-011) needs all of it on screen and the unverifiable parts prepared for a person.

**Built.** U-001 to U-004 (start course with generating, refused, limited and failed states; session screens with a context bar built from state alone; course, concept and session-summary pages; dashboard rework). G-013 review mode: a `review` mode in the core session machine and `packages/core/src/review.ts`. Decision (D-L13): a review serves only unseen variant groups, never transfer items, and allows one nudge, so every review answer is independent evidence for the unchanged G-012 rules; the tutor is closed in a review for the same reason. Raw policy reasons ("call-stack is UNKNOWN") are turned into prose for display only (`explainNextAction`).
**Q tasks.** Q-003: report button (one per student and question, 10 per day, only for questions in the student's own session) and deterministic flags (strong students failing far above their own baseline, or nobody passing), both in `/admin`; migration 0013. Q-002: `bun run check:prompts` runs one case per runtime role on each configured target of its tier; `--fake` dry run is all green and the tests show the checks fail on leaks, bad schema, a wrong solver and a gullible evaluator. Q-001 and Q-004 are runbooks and generated sheets only: no repo evidence supports an OpenRouter id, and nothing was reviewed. Q-005: a Playwright walkthrough of 39 steps against `next dev` with in-process PGlite and a fake provider (`TUTORIO_E2E_FAKE=1` , no `DATABASE_URL` and NODE_ENV not production; one aging route exists only in that mode).
**Found along the way.** An inline `import { type X }` under `verbatimModuleSyntax` keeps the import and dragged the database client into a client bundle; `import type` fixes it. `@tutorio/db/testing` read `import.meta.dirname` at import time, which is undefined in a Next bundle; it is now read when needed.
**Not verified.** Visual quality by a person, keyboard and screen-reader use, colour contrast by tool, anything with a real model. Dated evidence: `docs/e2e-2026-11-08/` and `docs/E2E_VALIDATION_2026-11-08.json`.

**Review round 1 (2026-11-08).** (1) `explainNextAction` "complete" now judges the whole course from real mastery: it says every concept is done only when every concept is proficient or mastered, otherwise it names the blocked or weakest concept; the course and summary pages no longer headline "Course complete" unless that is true. (2) Admin "Retire question" (migration 0014, `retired_question`: who, when): selection excludes retired questions everywhere a retired template was already excluded, and notes worked examples skip them. Mastery is not recomputed and past attempts are kept; voiding attempts that used a wrong key is a follow-up. (3) Flagging computes the "I don't know" boolean in SQL and no longer loads response text. (4) Test fakes moved to `@tutorio/learning/testing`. (5) The walkthrough runs axe-core (WCAG 2 A/AA rules) on every step and fails on serious or critical violations, plus a keyboard-only answer, hint, submit, continue path. (6) The start-course date check (not before today in UTC, up to five years out, with `min` on the field) was already in place and tested. (7) Review prose follows the state (mastered or proficient). (8) The unique report index is now partial on open reports.
