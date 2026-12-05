# Tutorio

Student AI Learning System. An adaptive tutor that models what a student knows, picks the next learning action with rules (not the LLM), and proves mastery through evidence. Planning documents live in [`docs/`](docs/); a dated record of what was built and why is in [`docs/LOGBOOK.md`](docs/LOGBOOK.md).

## North Star
Build an adaptive AI learning system that moves a student from a learning goal to demonstrated mastery through diagnosis, teaching, active practice, error diagnosis, targeted reteaching, assessment, and (post-MVP) spaced review.

## MVP
Topic → diagnostic → targeted teaching → practice → evaluation → misconception detection → reteach → retry → novel transfer question → mastery state → persistent progress.

The MVP ships with one hand-authored topic, **recursion**, and can also build a verified course for basic programming, maths, physics, and chemistry topics (open topics, D-8). Mastery is earned in steps: DEVELOPING, PROFICIENT, then MASTERED after an independent correct answer at least 7 days later (spaced review). Study notes with export and dashboard due-review entry points are implemented. Due reviews open a dedicated review session (G-013): one fresh question per due concept, one nudge at most.

## Editions
- **Tutorio** (web, `apps/web`): the standard edition, powered by a provider API key through the runtime model gateway.
- **Tutorio Dev Mode** (desktop, `apps/desktop`, currently 0.5.6): a Tauri app for developers and power learners that uses a local CLI coding agent (Claude Code, Codex, OpenCode or Antigravity) as the lead tutor and a different one as an independent checker. It builds subtopic roadmaps, study guides with worked examples and diagrams, and opt-in assessments, and keeps everything in a local SQLite workspace. It runs on macOS 12 Monterey. See [`apps/desktop/README.md`](apps/desktop/README.md).

## Getting started

Requires [Bun](https://bun.sh) (the workspace scripts call `bun run`). Copy `.env.example` to `.env.local` at the repo root and set the database URL and at least one model key (`GEMINI_API_KEY`, `OPENROUTER_API_KEY` or `CLEANAPIS_API_KEY`). `.env.local` is untracked; never commit it.

```bash
bun install
bun run typecheck
bun run lint
bun run test
```

Other commands:
- `bun run test:pg` runs the database tests against a real Postgres server.
- From `packages/learning`: `bun run bench:generation` runs the generation benchmark against real models (slow; it paces itself for free-tier rate limits and writes to the untracked `benchmark-results/`), and `bun run bench:score <review.csv>` scores a filled-in key review.

Layout: `apps/web` (Next.js), `apps/desktop` (Dev Mode: Tauri app and UI), `apps/shell` (Rust crates behind Dev Mode: agent engine, ACP, MCP authoring tools, verification and local store), `packages/core` (pure rules: mastery, selection, grading, review schedule), `packages/db` (Drizzle and repositories), `packages/learning` (the learning service and course generation), `packages/ai` (the model gateway), `packages/content` (the recursion curriculum and benchmark requests).

## Two separate kinds of "model" in this project

This project deals with two unrelated uses of AI models. Do not mix them up.

### 1. Development workflow (who writes the code)
Coding agents that build the product. Roles:
- **Architect (Claude Opus 5.5):** architecture/reasoning, product decisions, difficult debugging, final review and acceptance.
- **Builder (Claude Sonnet 5.5):** primary implementation of production features and integrations.
- **Scout (Claude Haiku 5.5):** repository/code research, exploration, small isolated implementation tasks, tests, migrations, documentation, repetitive fixes.

Rules:
- Do not let multiple agents edit the same files concurrently unless the work has been explicitly partitioned.
- The Architect reviews Builder/Scout output before a feature is considered complete.

See `docs/09_AGENT_WORK_PROTOCOL.md`.

### 2. Runtime AI (what the product calls while a student learns)
The product calls LLMs through a provider-agnostic **model gateway** using capability tiers (`fast`, `standard`, `reasoning`, `verifier`), not vendor model names. Providers are OpenRouter, Google Gemini and CleanAPIs, with ordered failover per tier and different models for different jobs (a cheap model writes questions, a different model family independently checks the answers). Model ids live only in the gateway config. Anthropic models are **not** used at runtime at launch (they are used only in the development workflow).

Generated questions are verified in layers: structural rules, a recomputed answer run in a sandbox, and an independent solve by another model. Each course has a token and call budget. See the logbook for why.

See `docs/02_SYSTEM_ARCHITECTURE.md` and `docs/03_AI_ORCHESTRATION.md`.

## Core principle
The product is not "a council of chatbots." Agents are an internal orchestration mechanism. The user experiences an adaptive learning system.

## Documents
- [`docs/START_HERE.md`](docs/START_HERE.md) — how to run this project
- [`docs/01_PRD.md`](docs/01_PRD.md) — production product requirements
- [`docs/02_SYSTEM_ARCHITECTURE.md`](docs/02_SYSTEM_ARCHITECTURE.md) — technical architecture and MVP decisions
- [`docs/03_AI_ORCHESTRATION.md`](docs/03_AI_ORCHESTRATION.md) — agent roles, contracts, runtime model routing
- [`docs/04_DATA_MODEL.md`](docs/04_DATA_MODEL.md) — domain model and persistence
- [`docs/05_UX_SPEC.md`](docs/05_UX_SPEC.md) — product flows and screens
- [`docs/06_EVALUATION.md`](docs/06_EVALUATION.md) — learning-quality and product evaluation
- [`docs/07_SECURITY_PRIVACY.md`](docs/07_SECURITY_PRIVACY.md) — security, privacy, abuse, and safety requirements
- [`docs/08_EXECUTION_PLAN.md`](docs/08_EXECUTION_PLAN.md) — phased delivery plan and task split
- [`docs/09_AGENT_WORK_PROTOCOL.md`](docs/09_AGENT_WORK_PROTOCOL.md) — rules for development-agent collaboration
- [`docs/10_SCREEN_PLAN.md`](docs/10_SCREEN_PLAN.md) — screen plan
- [`docs/11_INPUT_OUTPUT_AND_TOOLS.md`](docs/11_INPUT_OUTPUT_AND_TOOLS.md) — input, output and tools
- [`docs/12_MATERIALS_AND_EXAM_PREP.md`](docs/12_MATERIALS_AND_EXAM_PREP.md) — study materials, past questions and exam prep
- [`docs/13_FRONTEND_REDESIGN.md`](docs/13_FRONTEND_REDESIGN.md) — semester-first frontend redesign
- [`docs/14_PHASE_3G_BUILD_PLAN.md`](docs/14_PHASE_3G_BUILD_PLAN.md) — Phase 3g build plan
- [`docs/15_LOCAL_HANDOFF.md`](docs/15_LOCAL_HANDOFF.md) — local handoff for the remaining Phase 3g and 3h work
- [`docs/MODEL_SELECTION_RUNBOOK.md`](docs/MODEL_SELECTION_RUNBOOK.md) — how runtime models are chosen per tier
- [`docs/PROGRESS.md`](docs/PROGRESS.md) — checklist of what is built and what is left
- [`docs/PROJECT_STATUS_AUDIT_2026-10-18.md`](docs/PROJECT_STATUS_AUDIT_2026-10-18.md) — audit findings, evidence, and PR #1 remediation status
- [`docs/AUDIT_REPRODUCTION.md`](docs/AUDIT_REPRODUCTION.md) — manual audit commands and their scope
- [`docs/LOGBOOK.md`](docs/LOGBOOK.md) — what was done, in order, and the decisions behind it
- [`docs/TASK_BOARD.json`](docs/TASK_BOARD.json) — machine-readable task list (must match `08_EXECUTION_PLAN.md`)

## Definition of MVP
A student can choose a topic, complete a short diagnostic, receive an adaptive lesson, answer questions, receive targeted feedback, retry, answer a novel transfer question, and receive a mastery state that persists.
