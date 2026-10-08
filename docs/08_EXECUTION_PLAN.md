# 08 — Execution Plan & Task Split

`TASK_BOARD.json` mirrors this document. When one changes, update the other in the same commit.

## Operating model

Use one primary implementation branch/worktree and clearly separated feature branches/worktrees when parallel work is required.

### Development roles

These are roles for the coding agents building the product. They are independent of which LLM the product calls at runtime.

| Role | Model | Primary responsibility | Examples |
|---|---|---|---|
| Architect | Claude Opus 5.5 | Reasoning, architecture, hard debugging, final review | PRD decisions, architecture review, difficult failures |
| Builder | Claude Sonnet 5.5 | Production implementation | frontend, backend, orchestration, integrations |
| Scout | Claude Haiku 5.5 | Research/exploration + small implementation | repo search, API reconnaissance, tests, migrations, small fixes |

---

## Phase 0 — Architect: architecture and planning

### O-001
Review this entire document pack.
Deliver:
- remaining contradictions
- missing requirements
- architectural risks
- MVP cuts
- recommended implementation order

### O-002
Define exact MVP domain model and session state machine (starting from `02` and `04`).

### O-003
Define agent contracts and JSON schemas.

### O-004
Define evaluation benchmark and golden dataset format.

### O-005
Approve final technical plan, including:
- runtime LLM provider and tier-to-model mapping (not Anthropic at launch)
- ORM/query layer
- auth approach
- deployment target

**Output:** `docs/reviews/architect-mvp-architecture.md`

---

## Phase 0b — Content

### C-001
Author the recursion curriculum seed: concepts, prerequisites, question bank (with variant groups and transfer items), rubrics, authored hints, misconception catalog. Architect drafts; a human reviews every answer key.

### C-002
Author the golden evaluation dataset for recursion (see `06_EVALUATION.md`). Must include human-written items, not only model-generated ones.

---

## Phase 1 — Scout: repository reconnaissance

### H-001
Inspect existing repository structure.

### H-002
Identify existing auth/database/UI/API conventions.

### H-003
Find relevant dependencies and reusable utilities.

### H-004
Research the chosen runtime provider's SDK/API requirements (structured output, timeouts, rate limits, data retention).

### H-005
Produce implementation map without modifying production code.

**Output:** `docs/research/repo-map.md`

This phase should happen before the Builder starts broad implementation.

---

## Phase 2 — Builder: foundation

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
AI model gateway abstraction (tiers, provider adapter, config mapping).

### S-007
Structured agent invocation (schema validation, AgentRun recording).

---

## Phase 3 — Builder: core learning loop

### S-008
Diagnostic flow.

### S-009
Teacher agent.

### S-010
Practice-question selection from the question bank.

### S-011
Answer evaluation (deterministic + LLM rubric grading).

### S-012
Error diagnosis.

### S-013
Hint ladder.

### S-014
Reteach/retry/transfer loop.

### S-015
Mastery update rules and MasteryEvent audit trail.

### S-016
Persistent progress and basic dashboard.

---

## Phase 4 — Scout: focused implementation support

### H-006
Generate unit tests for domain utilities.

### H-007
Add schema validation tests.

### H-008
Implement isolated UI polish tickets.

### H-009
Write migrations/data fixtures and the curriculum seed loader.

### H-010
Add telemetry fields.

### H-011
Run repository-wide static checks and summarize failures.

The Scout may fix isolated issues only when:
- file scope is clear
- behavior is specified
- no architecture decision is required

---

## Phase 5 — Architect review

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

1. additional seeded topics
2. sandboxed code execution
3. LLM-generated questions with answer verification
4. spaced repetition (unlocks MASTERED)
5. document ingestion and syllabus mapping
6. knowledge graph
7. exam mode
8. project mode
9. multi-provider model routing
10. research agent

---

## Parallelization rules

Good parallelization:
- Scout researches the provider API while the Builder builds unrelated UI.
- Scout writes tests while the Builder implements an isolated service.
- Architect reviews architecture while the Scout audits repository conventions.
- Content authoring (C-001/C-002) runs alongside Phase 1–2.

Bad parallelization:
- two agents editing the same service
- Builder changing schema while the Scout builds against an unstable schema
- multiple agents independently redesigning the orchestrator

---

## Task dependency graph

```text
Architect architecture (O-001..O-005)
       |
       +--------------------+
       v                    v
Scout repository research   Content (C-001, C-002)
       |                    |
       v                    |
Builder foundation          |
       |                    |
       +----------+---------+
       |          |
       v          v
Builder AI loop   Scout tests/utilities
       |          |
       +----+-----+
            |
            v
     Architect review (O-006..O-011)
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
- Architect review passes for architectural/high-risk work

---

## Suggested first 10 tasks

1. Architect: validate PRD and architecture (O-001).
2. Architect: choose runtime provider, ORM, auth (O-005).
3. Architect + human: recursion curriculum seed (C-001).
4. Scout: inspect repo and produce implementation map (H-001..H-005).
5. Builder: scaffold application and auth (S-001, S-002).
6. Builder: database schema (S-003).
7. Builder: model gateway and agent invocation (S-006, S-007).
8. Builder: diagnostic → teaching → practice flow (S-008..S-010).
9. Builder: evaluation, hints, reteach, mastery loop (S-011..S-016).
10. Architect: adversarial MVP review (O-006..O-011).
