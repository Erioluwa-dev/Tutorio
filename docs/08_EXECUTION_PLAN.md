# 08 — Execution Plan & Task Split

## Operating model

Use one primary implementation branch/worktree and clearly separated feature branches/worktrees when parallel work is required.

### Model roles

| Model | Primary responsibility | Examples |
|---|---|---|
| Opus 5.5 | Reasoning, architecture, hard debugging, final review | PRD decisions, architecture review, difficult failures |
| Sonnet 5.5 | Production implementation | frontend, backend, orchestration, integrations |
| Haiku 5.5 | Research/exploration + small implementation | repo search, API reconnaissance, tests, migrations, small fixes |

Anthropic currently positions Haiku 5.5 for high-volume/cost-sensitive and small coding tasks, Sonnet 5.5 for agentic coding, and Opus 5.5 for complex long-running work. citeturn0search0turn0search1turn0search3

---

## Phase 0 — Opus: architecture and planning

### O-001
Review this entire document pack.
Deliver:
- contradictions
- missing requirements
- architectural risks
- MVP cuts
- recommended implementation order

### O-002
Define exact MVP domain model and state machine.

### O-003
Define agent contracts and JSON schemas.

### O-004
Define evaluation benchmark.

### O-005
Approve final technical plan.

**Output:** `docs/reviews/opus-mvp-architecture.md`

---

## Phase 1 — Haiku: repository reconnaissance

### H-001
Inspect existing repository structure.

### H-002
Identify existing auth/database/UI/API conventions.

### H-003
Find relevant dependencies and reusable utilities.

### H-004
Research official provider SDK/API requirements.

### H-005
Produce implementation map without modifying production code.

**Output:** `docs/research/repo-map.md`

This phase should happen before Sonnet starts broad implementation.

---

## Phase 2 — Sonnet: foundation

### S-001
Application shell.

### S-002
Authentication.

### S-003
Database schema/migrations.

### S-004
Course/topic/session APIs.

### S-005
Basic learning-session UI.

### S-006
AI model gateway abstraction.

### S-007
Structured agent invocation.

---

## Phase 3 — Sonnet: core learning loop

### S-008
Diagnostic flow.

### S-009
Teacher agent.

### S-010
Practice-question generation.

### S-011
Answer evaluation.

### S-012
Error diagnosis.

### S-013
Hint ladder.

### S-014
Reteach/retry loop.

### S-015
Mastery update.

### S-016
Persistent progress.

---

## Phase 4 — Haiku: focused implementation support

### H-006
Generate unit tests for domain utilities.

### H-007
Add schema validation tests.

### H-008
Implement isolated UI polish tickets.

### H-009
Write migrations/data fixtures.

### H-010
Add telemetry fields.

### H-011
Run repository-wide static checks and summarize failures.

Haiku may fix isolated issues only when:
- file scope is clear
- behavior is specified
- no architecture decision is required

---

## Phase 5 — Opus review

### O-006
Review core learning loop.

### O-007
Attack mastery logic.

### O-008
Attack grading reliability.

### O-009
Attack prompt-injection and answer-leakage risks.

### O-010
Review UX against learning principles.

### O-011
Approve or reject MVP readiness.

---

## Phase 6 — Beta features

Only after MVP passes:

1. document ingestion
2. syllabus mapping
3. knowledge graph
4. spaced repetition
5. exam mode
6. project mode
7. richer model routing
8. research agent

---

## Parallelization rules

Good parallelization:
- Haiku researches API while Sonnet builds unrelated UI.
- Haiku writes tests while Sonnet implements an isolated service.
- Opus reviews architecture while Haiku audits repository conventions.

Bad parallelization:
- two agents editing the same service
- Sonnet changing schema while Haiku builds against an unstable schema
- multiple agents independently redesigning the orchestrator

---

## Task dependency graph

```text
Opus architecture
       |
       v
Haiku repository research
       |
       v
Sonnet foundation
       |
       +----------+
       |          |
       v          v
Sonnet AI loop   Haiku tests/utilities
       |          |
       +----+-----+
            |
            v
       Opus review
            |
            v
       MVP acceptance
            |
            v
        Beta work
```

---

## Definition of Done

A task is not done because code compiles.

It is done when:
- implementation matches the task specification
- tests exist at the appropriate level
- failure paths are handled
- telemetry is present where needed
- no unrelated changes are included
- documentation is updated
- Opus review passes for architectural/high-risk work

---

## Suggested first 10 tasks

1. Opus: validate PRD and architecture.
2. Haiku: inspect repo and produce implementation map.
3. Sonnet: scaffold application/domain boundaries.
4. Sonnet: database schema.
5. Sonnet: learning-session UI.
6. Sonnet: model gateway.
7. Sonnet: diagnostic → teaching → practice flow.
8. Haiku: tests and schema validation.
9. Sonnet: evaluation + mastery loop.
10. Opus: adversarial MVP review.
