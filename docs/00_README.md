# Student AI Learning System — Production Planning Pack

## North Star
Build an adaptive AI learning system that moves a student from a learning goal to demonstrated mastery through diagnosis, teaching, active practice, error diagnosis, targeted reteaching, assessment, and spaced review.

## MVP
Topic → diagnostic → targeted teaching → practice → evaluation → misconception detection → reteach → re-test → mastery state.

## Model delegation
- **Opus 5.5:** architecture/reasoning, product decisions, difficult debugging, final review and acceptance.
- **Sonnet 5.5:** primary implementation of production features and integrations.
- **Haiku 5.5:** repository/code research, exploration, small isolated implementation tasks, tests, migrations, documentation, repetitive fixes.
- Do not let multiple agents edit the same files concurrently unless the work has been explicitly partitioned.
- Opus reviews Sonnet/Haiku output before a feature is considered complete.

## Core principle
The product is not "a council of chatbots." The council is an internal orchestration mechanism. The user experiences an adaptive learning system.

## Documents
1. 00_README.md — project north star and agent rules
2. 01_PRD.md — production product requirements
3. 02_SYSTEM_ARCHITECTURE.md — technical architecture
4. 03_AI_ORCHESTRATION.md — agent roles, protocols, model routing
5. 04_DATA_MODEL.md — domain model and persistence
6. 05_UX_SPEC.md — product flows and screens
7. 06_EVALUATION.md — learning-quality and product evaluation
8. 07_SECURITY_PRIVACY.md — security, privacy, abuse, and safety requirements
9. 08_EXECUTION_PLAN.md — phased delivery plan and task split
10. 09_AGENT_WORK_PROTOCOL.md — exact rules for Opus/Sonnet/Haiku collaboration

## Definition of MVP
A student can choose a topic, complete a short diagnostic, receive an adaptive lesson, answer questions, receive targeted feedback, retry, and receive a mastery state that persists.
