# START HERE

## Development sequence

Roles are defined in `09_AGENT_WORK_PROTOCOL.md`: **Architect** = Claude Opus 5.5, **Builder** = Claude Sonnet 5.5, **Scout** = Claude Haiku 5.5.

1. Give the **Architect** `01_PRD.md`, `02_SYSTEM_ARCHITECTURE.md`, `03_AI_ORCHESTRATION.md`, `04_DATA_MODEL.md`, and `09_AGENT_WORK_PROTOCOL.md`.
2. The Architect produces the final architecture decision record and implementation order (tasks O-001 to O-005). Do not code yet.
3. Give the **Scout** the approved plan to inspect the repository, existing conventions, dependencies, and relevant files (H-001 to H-005). The Scout does not redesign the architecture.
4. Give the **Builder** the approved architecture + repository map and assign one feature slice at a time.
5. Give the **Scout** bounded support tickets in parallel only when their files do not overlap with active Builder work.
6. After each major vertical slice, give the **Architect** the diff, tests, and relevant docs for review.
7. Do not start document ingestion, spaced repetition, knowledge graphs, LLM-generated questions, code execution, or multi-agent council behavior until the basic adaptive learning loop passes evaluation.

## First actual build target

Make this work end-to-end for the seeded **recursion** curriculum:

Topic
→ diagnostic
→ teaching
→ student answer
→ evaluation
→ error diagnosis
→ targeted reteach
→ retry
→ novel transfer question
→ mastery update
→ persistent progress

If that loop is not good, adding more agents only makes a bad system more complicated.
