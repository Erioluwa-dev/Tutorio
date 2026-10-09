# Tutorio

Student AI Learning System — production planning pack. Planning documents live in [`docs/`](docs/).

## North Star
Build an adaptive AI learning system that moves a student from a learning goal to demonstrated mastery through diagnosis, teaching, active practice, error diagnosis, targeted reteaching, assessment, and (post-MVP) spaced review.

## MVP
Topic → diagnostic → targeted teaching → practice → evaluation → misconception detection → reteach → retry → novel transfer question → mastery state → persistent progress.

The MVP ships with one hand-authored topic: **recursion**.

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
The product calls LLMs through a provider-agnostic **model gateway** using capability tiers (`fast`, `standard`, `reasoning`), not vendor model names. The provider is chosen in task O-005 and must be swappable by configuration. Anthropic models are **not** used at runtime at launch (they are used only in the development workflow).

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
- [`docs/PROGRESS.md`](docs/PROGRESS.md) — checklist of what is built and what is left
- [`docs/TASK_BOARD.json`](docs/TASK_BOARD.json) — machine-readable task list (must match `08_EXECUTION_PLAN.md`)

## Definition of MVP
A student can choose a topic, complete a short diagnostic, receive an adaptive lesson, answer questions, receive targeted feedback, retry, answer a novel transfer question, and receive a mastery state that persists.
