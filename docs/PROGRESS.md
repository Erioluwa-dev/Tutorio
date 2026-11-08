# Progress Checklist

What has been built and what is left for the MVP. Task IDs refer to `08_EXECUTION_PLAN.md`.

Phase 3e (8 November 2026) is recorded in the section below. Updated through 20 October 2026. The dated audit preserves the original observations; its remediation table and `PR_VALIDATION_2026-10-19.json` record PR #1. The review follow-up is listed below, with verification in `REVIEW_VALIDATION_2026-10-20.json`. Human review and post-MVP items remain open explicitly.

7 November consolidation: PR #2's learning fixes and PR #3's input/output tools are combined with atomic upload/photo quotas, reconciled migrations and explicit sandbox packaging. The 476 selected passing tests, migration upgrade regression, static checks and packaged-runtime smoke check are recorded in `CONSOLIDATION_VALIDATION_2026-11-07.md`.

## Planning and decisions
- [x] Planning pack reviewed, inconsistencies fixed (O-001)
- [x] Domain model and session state machine defined (O-002)
- [x] Agent output contract defined (O-003)
- [x] Stack chosen: Drizzle + Postgres, Better Auth (email + password), OpenRouter + Gemini with ordered failover (O-005)
- [x] Evaluation benchmark and golden dataset format defined (O-004)

## Content
- [x] Recursion curriculum drafted and expanded: 6 concepts, 61 questions, hints, 12 misconceptions (C-001)
- [x] Code-based answer keys verified by executing Python
- [ ] Human review of answer keys and the 4 free-text rubrics (curriculum stays `draft` until then); sheets prepared in `HUMAN_REVIEW_SHEETS.md` (Q-004)
- [x] Bank expanded to 61 questions: every concept has at least 6 practice and 2 transfer variant groups, code answer keys verified by executing Python
- [x] Model capability eval (`bench:models`) and tutor reply suite (`bench:tutor`); first runs: flash-lite fits solver, hint, evaluator, analyzer and planner; DeepSeek fits solver, evaluator and analyzer but fails planner JSON; gemini-3.8-flash untested (free-tier quota exhausted)
- [x] Hand-written recursion golden set removed (C-002 dropped: no self-written evaluation notes); evaluator capability is measured with code-verified probes instead (`bench:models`)

## Foundation
- [x] Bun monorepo, strict TypeScript, ESLint (S-001)
- [x] Next.js web app (S-001)
- [x] Email + password login with Better Auth (S-002)
- [ ] Google sign-in (post-MVP)
- [x] Database schema and migrations with Drizzle (S-003)
- [x] User-scoped repositories, optimistic session saves, atomic mastery updates (S-004)
- [x] AI gateway: tiers, OpenRouter + Gemini, failover, circuit breaker, schema-validated output, run telemetry (S-006, S-007)
- [ ] Real model ids chosen for each tier (Gemini ids are pinned; OpenRouter entries are still placeholders; runbook ready, Q-001 awaiting a person with keys)

## Learning loop
- [x] Diagnostic flow (S-008)
- [x] Teacher explanations and targeted reteach (S-009, S-014)
- [x] Question selection: practice, retry from unseen variant group, transfer (S-010); practice and retry never use transfer items
- [x] Grading: deterministic first, LLM rubric for free text with escalation (S-011)
- [x] Structured rubrics: per-criterion verdicts from the Evaluator, grade computed in code, learning and exam strictness
- [x] Error diagnosis: catalog match first, LLM fallback (S-012)
- [x] Hint ladder with runtime answer-leak checks for digits, number words, and narrow ranges, plus full-solution confirmation (S-013)
- [x] Mastery rules with audit trail (S-015)
- [x] Next-action recommendation
- [x] LLM failure fallbacks and per-session LLM budget
- [ ] "Ask a question" box inside lessons (proposed, not yet planned)

## Open topics (D-8, Phase 3b)
- [x] Plan, design and decision record (G-001)
- [x] Topic intake and concept-map planner with a domain gate: programming, maths, physics, and chemistry enabled (G-002)
- [x] Question generation with structural checks, independent solve and hint leak check (G-003)
- [x] Generated courses stored as ordinary curricula and reused by request key; race-safe; atomic daily attempt limit per student, including failed/refused generation (G-004)
- [x] Topic entry screen; "recursion" still opens the hand-written course (G-005)
- [x] Real-provider generation smoke test recorded for a fresh maths course; human review remains a separate gate below
- [x] "I don't know" answers: recorded as an honest gap, no AI call, encouraging feedback (G-006)
- [x] Diagnostic answers only steer: no transfer items in diagnostics, so a diagnostic can reach at most DEVELOPING (G-007)
- [x] Top up a generated concept when a student runs out of questions, with the same verification (G-008)
- [x] Generation benchmark harness: golden requests, gates, report and human review sheet (G-009)
- [x] Generation benchmark run against real models; all automatic gates pass (see `docs/LOGBOOK.md`, entries 5 to 15)
- [ ] Human review of the generation benchmark keys (G-009 gate). A model review (`review.model.csv`) found 8 wrong keys in 408; a person must check the flagged rows and a sample
- [x] Layered answer-key verification: structural rules, computed maths answers, different-family Solver (DeepSeek V4 Flash), per-course budgets (G-011)
- [x] Student-behaviour flagging of suspect questions and a report-question button, both feeding `/admin` (Q-003)
- [x] Generated Python output questions verified by running them in a sandbox: Pyodide in a locked-down child process (G-010)

## Screens
- [x] Sign-up, sign-in, sign-out
- [x] Dashboard: mastery per concept, weak areas, recent activity, next action, resumable sessions, and live due-review entry points (S-016, G-013)
- [x] Start-course form; `/courses/new` is available from the dashboard after the first course
- [x] Learning session screens for every step, with feedback and mastery evidence (S-005)
- [x] Start-course and generating screens with refused, limited and failed states (U-001)
- [x] Learning session sub-states with the context bar (U-002)
- [x] Course detail, concept mastery and session summary (U-003)
- [x] Dashboard rework (U-004), UI polish (H-008)
- [ ] UX review against learning principles (O-010)

## Infrastructure
- [x] Neon project config (`neon.ts`, `hello.ts`)
- [x] Neon project linked and database env set up locally
- [x] Migrations, seed and `db:check` verified against a real Postgres 16 server
- [x] Migrations and seed confirmed on Neon (`db:migrate`, `db:seed`, `db:check` against a Neon dev branch)
- [x] Separate browser/Postgres and real-provider/PGlite smoke tests recorded in the audit; exhaustive combined coverage remains open

## Testing and quality
- [x] Unit and integration coverage across all packages: 497 passing after the 20 October follow-up (core 169, AI 13, content 92, database 34, learning 161, web 28). `REVIEW_VALIDATION_2026-10-20.json` records the Postgres workspace run and corrected-fixture rerun.
- [x] Acceptance flow tested with an in-process database and a fake AI provider
- [x] Production build passes without environment variables
- [x] Manual browser smoke script and historical screenshots recorded for signup, learning, hints, pause/resume, dashboard, and persistence; final post-fix browser traversal remains open
- [x] Real-Postgres test run, including concurrent requests (`bun run test:pg`)
- [ ] Prompts checked against real models (one-command check built and verified on the fake provider, Q-002; the real run is a human step)
- [x] Repository-wide typecheck/lint and recorded results (H-011; `PR_VALIDATION_2026-10-19.json`)

## MVP review and release
- [ ] Core learning loop review (O-006)
- [ ] Adversarial mastery logic review (O-007)
- [ ] Adversarial grading reliability review (O-008)
- [ ] Prompt-injection and answer-leakage review (O-009)
- [ ] MVP go/no-go (O-011)

## Post-MVP
- [x] Spaced review: review schedule, MASTERED, `review` next-action (G-012)
- [x] Dashboard due-review list starts a targeted learning session for each due concept (G-013 foundation)
- [x] Dedicated review-mode session flow, with review-specific selection and mastery evidence (G-013)
- [x] Study notes written by the Teacher on request, with grounded content, SVG visuals and export (N-001)
- [ ] More topics
- [ ] Exam mode, project mode, document ingestion

## 18 October 2026 audit follow-up
- [x] Applied the existing study-notes migration to Neon `dev` and configured `production` branches; read-only table audit confirms all 26 mapped tables, including `study_note`.
- [x] Added recovery for ungradable practice answers, with a Continue action.
- [x] Saved fallback study notes so provider failure produces visible, downloadable notes; cached note evidence is refreshed when read.
- [x] Added a retryable app-level error screen and aligned free-text/date validation with service limits.
- [ ] Human review remains required for authored curriculum keys/rubrics, generated benchmark keys, and final MVP quality gates.
- [x] PR review fixes added coverage for compound number phrases/ranges, fallback retries, scoped course progress, and due reviews. Reteach feedback may explain answers after grading.
- [x] All 486 workspace tests passed with learning test files in separate processes and an outer hard time limit; no file timed out. Results are in `PR_VALIDATION_2026-10-19.json`.
- [x] Final production build passed; runtime Node-path annotations removed the two Turbopack tracing warnings.
- [x] A complete browser traversal of the Phase 3e code against the fake provider (Q-005, `E2E_VALIDATION_2026-11-08.json`)
- [ ] A complete live browser traversal of the final code, every note visual, and printed/PDF output remains unverified.

## 20 October 2026 review follow-up
- [x] Refresh study-note evidence on page reads, cached requests and Markdown exports without regenerating content; exclude unverified attempts from counted evidence.
- [x] Reserve course-generation attempts atomically before provider calls. Failed and refused requests count toward the rolling 24-hour limit; known aliases remain reusable without model calls.
- [x] Add migration 0008 for the attempt ledger, preserving quota usage from existing generated curricula.
- [x] Show course completion only when every concept is proficient/mastered; otherwise describe an ended session. Correct paused-session labels and enforce the same 4,000-character answer limit in the UI, action and service.
- [x] Verify 497 unique tests using a real local Postgres workspace run plus the corrected generation-file rerun, 37 selected PGlite regressions, static checks and production build. Live browser/provider and human-review gates remain separate.

## Phase 3e MVP close-out (8 November 2026)
- [x] U-001 to U-004, G-013, H-008, Q-003 and Q-005 built (see the plan)
- [ ] Q-001 real model ids, Q-002 real-model prompt run, Q-004 human key reviews: prepared, awaiting a person (`MODEL_SELECTION_RUNBOOK.md`, `HUMAN_REVIEW_SHEETS.md`)
- [ ] Not verified: visual quality by a person, screen-reader and keyboard use, colour contrast by tool, any real model. The run-through uses scripted replies.
