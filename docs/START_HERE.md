# START HERE

## If you are using Claude Code

Run the project through this sequence:

1. Give **Opus 5.5** `01_PRD.md`, `02_SYSTEM_ARCHITECTURE.md`, `03_AI_ORCHESTRATION.md`, `04_DATA_MODEL.md`, and `09_AGENT_WORK_PROTOCOL.md`.
2. Ask Opus to produce the final architecture decision record and implementation order. Do not code yet.
3. Give **Haiku 5.5** the approved plan and ask it to inspect the repository, existing conventions, dependencies, and relevant files. Haiku should not redesign the architecture.
4. Give **Sonnet 5.5** the approved architecture + Haiku repository map and assign one feature slice at a time.
5. Give **Haiku 5.5** bounded support tickets in parallel only when their files do not overlap with active Sonnet work.
6. After each major vertical slice, give **Opus 5.5** the diff, tests, and relevant docs for review.
7. Do not start document ingestion, spaced repetition, knowledge graphs, or complex multi-model council behavior until the basic adaptive learning loop passes evaluation.

## First actual build target

Make this work end-to-end:

Topic
→ diagnostic
→ teaching
→ student answer
→ evaluation
→ error diagnosis
→ targeted reteach
→ retry
→ novel question
→ mastery update
→ persistent progress

If that loop is not good, adding more agents only makes a bad system more complicated.
