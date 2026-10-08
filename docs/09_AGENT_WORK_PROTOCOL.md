# 09 — Agent Work Protocol

## Purpose
Prevent the common failure mode where multiple AI agents produce incompatible code because they all reason from different assumptions.

This protocol covers the **development** agents that build the product. It has nothing to do with the product's runtime LLM provider (see `03_AI_ORCHESTRATION.md`).

| Role | Model |
|---|---|
| Architect | Claude Opus 5.5 |
| Builder | Claude Sonnet 5.5 |
| Scout | Claude Haiku 5.5 |

## Golden rule
**Architect decides. Builder builds. Scout investigates and handles bounded work. Architect verifies.**

## Before implementation
Every Builder/Scout task must contain:
- objective
- files/scope
- acceptance criteria
- dependencies
- explicit non-goals

## Architect responsibility
Architect owns:
- architecture
- ambiguous decisions
- domain contracts
- high-risk reasoning
- final acceptance

Architect should not waste time on trivial file edits unless necessary for review.

## Builder responsibility
Builder owns:
- coherent production feature implementation
- integration work
- refactors spanning related modules
- end-to-end feature completion

Builder should not redesign architecture without an Architect decision when the change affects system boundaries.

## Scout responsibility
Scout owns:
- repository reconnaissance
- locating code
- API/SDK research
- extracting facts
- tests
- fixtures
- migrations
- documentation
- simple isolated implementation

If a Scout task reveals architectural ambiguity, stop and escalate to Architect.

## Handoff format

Each agent must finish with:

### Changed
Files changed and what changed.

### Verified
Commands/tests run and results.

### Assumptions
Anything assumed rather than verified.

### Risks
Potential issues.

### Next
Recommended next task.

## Review severity

### P0
Security, data loss, broken auth, incorrect educational evaluation.

### P1
Core learning loop incorrect or unreliable.

### P2
Feature bug with workaround.

### P3
Polish/documentation.

Architect must review all P0/P1 changes.

## Git discipline

Prefer small commits:
- feat:
- fix:
- test:
- refactor:
- docs:
- chore:

Never mix unrelated work.

## Context discipline

Do not paste the entire repository into every agent.

Give agents:
- task
- relevant files
- contracts
- required docs
- recent decisions

Use repository indexes/context files where available.

## Final review checklist

Architect checks:
- Does the implementation satisfy the PRD?
- Does the system actually adapt?
- Is mastery based on evidence?
- Can the student become dependent on hints?
- Can the evaluator be wrong?
- Are model failures recoverable?
- Are costs bounded?
- Are student data boundaries correct?
- Are tests meaningful?
- Did implementation introduce unnecessary complexity?

A feature is not production-ready until these questions have acceptable answers.
