# Student AI Learning System — Production Planning Pack

## North Star
Build an adaptive AI learning system that moves a student from a learning goal to demonstrated mastery through diagnosis, teaching, active practice, error diagnosis, targeted reteaching, assessment, and (post-MVP) spaced review.

## MVP
Topic → diagnostic → targeted teaching → practice → evaluation → misconception detection → reteach → retry → novel transfer question → mastery state → persistent progress.

The MVP ships with one hand-authored topic: **recursion**.

## Two separate kinds of "model" in this project

This pack deals with two unrelated uses of AI models. Do not mix them up.

### 1. Development workflow (who writes the code)
Coding agents that build the product. Roles:
- **Architect:** architecture/reasoning, product decisions, difficult debugging, final review and acceptance.
- **Builder:** primary implementation of production features and integrations.
- **Scout:** repository/code research, exploration, small isolated implementation tasks, tests, migrations, documentation, repetitive fixes.

Rules:
- Do not let multiple agents edit the same files concurrently unless the work has been explicitly partitioned.
- The Architect reviews Builder/Scout output before a feature is considered complete.

See `09_AGENT_WORK_PROTOCOL.md`.

### 2. Runtime AI (what the product calls while a student learns)
The product calls LLMs through a provider-agnostic **model gateway** using capability tiers (`fast`, `standard`, `reasoning`), not vendor model names. The provider is chosen in task O-005 and must be swappable by configuration. Anthropic models are **not** used at launch.

See `02_SYSTEM_ARCHITECTURE.md` and `03_AI_ORCHESTRATION.md`.

## Core principle
The product is not "a council of chatbots." Agents are an internal orchestration mechanism. The user experiences an adaptive learning system.

## Documents
- START_HERE.md — how to run this project
- 00_README.md — project north star and conventions
- 01_PRD.md — production product requirements
- 02_SYSTEM_ARCHITECTURE.md — technical architecture and MVP decisions
- 03_AI_ORCHESTRATION.md — agent roles, contracts, runtime model routing
- 04_DATA_MODEL.md — domain model and persistence
- 05_UX_SPEC.md — product flows and screens
- 06_EVALUATION.md — learning-quality and product evaluation
- 07_SECURITY_PRIVACY.md — security, privacy, abuse, and safety requirements
- 08_EXECUTION_PLAN.md — phased delivery plan and task split
- 09_AGENT_WORK_PROTOCOL.md — rules for development-agent collaboration
- TASK_BOARD.json — machine-readable task list (must match `08_EXECUTION_PLAN.md`)

## Definition of MVP
A student can choose a topic, complete a short diagnostic, receive an adaptive lesson, answer questions, receive targeted feedback, retry, answer a novel transfer question, and receive a mastery state that persists.
