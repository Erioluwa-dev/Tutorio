# 15 — Local handoff: the remaining Phase 3g and 3h work

Written 2026-11-24 when the build moved from cloud sessions to local work. Branch: `claude/eloquent-noether-03p3mw`. The detailed specs are in `14_PHASE_3G_BUILD_PLAN.md` (contracts, file ownership, data models, decisions D-12 to D-33); decisions D-34 and D-35 are in `02_SYSTEM_ARCHITECTURE.md`. This file is the order of work, the lessons from the cloud run, and a prompt you can paste into a local agent for each task.

## Status as of 2026-11-28

27 of the 34 exam-prep and frontend handoff tasks are complete in the local integration branch `tutorio/phase3g-local`. Use `TASK_BOARD.json` for current task state. The integration branch on GitHub is `claude/eloquent-noether-03p3mw`.

| Remaining tasks | What is needed |
|---|---|
| E-010 opt-in sharing | Human review of `origin/tutorio/e010-local` at `7295218`, then integrate the approved change and connect the V-005 consent toggle. |
| E-009 re-marking | E-010 integration first, followed by the separate human review of correction and replay behavior. |
| E-015 mock exams, V-008 mock CBT, V-009 results | E-015 waits for E-009. Both screens wait for E-015. |
| E-016 subject domains, E-017 essay marking | Real-model domain benchmarks and human review for E-016; consented essays scored by people for E-017. |

The integration branch currently ends its migration sequence at `0031_e022_code_languages`. Regenerate the approved E-010 migration against that sequence when integrating it.

## How to run things locally

- Install: `bun install` (Bun 1.3+). The SQLite, SymPy and mpmath wheels download on install and are hash-checked.
- Checks every task must pass: `bun run typecheck`, `bun run lint`, `bun run test`. The learning suite takes about 11 minutes.
- Real Postgres: in-memory PGlite hides some bugs (E-007 found one: postgres-js will not bind a `Date` inside a raw `sql` fragment). For any task with db changes, run its db tests against Postgres: `TEST_DATABASE_URL=postgres://USER:PASS@localhost:5432/postgres bun test --timeout 60000 <files>` in `packages/db`, or `bun run test:pg` with a `.env.local`.
- Browser check: `TUTORIO_E2E_FAKE=1` dev mode with the fake provider. The full walkthrough is `bun run --cwd apps/web e2e` (39 steps; it writes `docs/e2e-<date>/` and `docs/E2E_VALIDATION_<date>.json`: commit those only for a deliberate validation run).
- Jobs: background work runs from `POST /api/jobs/tick` with header `x-jobs-secret: $JOBS_SECRET`, and from `after()` on the pages that enqueue work. Locally, set `JOBS_SECRET` in `.env.local` and call the tick with curl, or rely on `after()`.

## Rules that kept parallel work safe

1. **At most two agents at once.** More than that burned the usage limit in about four hours.
2. **One worktree per task** (`git worktree add ../tutorio-e008 -b e008 claude/eloquent-noether-03p3mw`). Merge back into `claude/eloquent-noether-03p3mw` with `--no-ff`.
3. **Migrations are renumbered at merge.** If two tasks both generate a migration, merge one, then in the second: delete its generated `.sql` and snapshot, take the integration branch's `meta/_journal.json`, and run `bun run --cwd packages/db db:generate --name <task>`. Keep any hand-written comment at the top of the SQL (E-003's backfill comment is the example).
4. **Registries take one line per task:** `apps/web/src/lib/material-handlers.ts`, `apps/web/src/lib/jobs.ts`, `apps/web/src/app/(app)/semester/[moduleId]/_backend/sections.tsx`, `packages/learning/src/prompt-check/cases.ts`, the package `index.ts` files. Conflicts there are expected: keep both sides.
5. **Watch for semantic clashes after a clean textual merge.** E-005 and E-007 both exported `listPaperItems`; only typecheck caught it. Always run typecheck after merging.
6. **New tables go in `packages/db/src/schema/<area>.ts`** (D-12). Only the wave's schema owner edits `schema.ts`.
7. **Backend UI goes in `_backend/` components** using the V-001 classes (`btn btn-primary` / `btn-secondary` / `btn-quiet` / `btn-danger`, `row-link`, `highlight-card`). Page restyles are the V-tasks.
8. **Models produce evidence; code decides** key status, mastery, priority and next action (D-5). Untrusted text reaches a model only through `fence()`.
9. **`docs/TASK_BOARD.json` and `docs/08_EXECUTION_PLAN.md` change in the same commit** (CLAUDE.md). Agents put doc changes in their handoff; the person merging applies them.

## Order of work

Each step lists what it waits for. Two steps that share a line can run in parallel.

| Step | Task | Waits for | Suggested model | Spec |
|---|---|---|---|---|
| 1 | E-012 notes grounded in uploads | nothing | Sonnet | 14 §E-012 |
| 1 | E-019 prerequisites across modules | nothing | Sonnet | 14 §E-019 |
| 2 | E-008 teacher role and key review queue | nothing (E-007 merged) | Sonnet | 14 §E-008 |
| 2 | E-010 opt-in sharing (P0 review) | nothing | Sonnet | 14 §E-010 |
| 3 | E-013 assignment modes | nothing | Sonnet | 14 §E-013 |
| 3 | E-011 exam blueprint and priority | E-019 | Sonnet | 14 §E-011 |
| 4 | E-009 re-grading and mastery replay (P0 review) | E-008, E-010, E-013 | Opus | 14 §E-009 |
| 4 | E-023 E-006 follow-ups | nothing | Sonnet | 08 §E-023 |
| 5 | E-020 semester plan | E-011 | Sonnet | 14 §E-020 |
| 5 | E-015 mock exams | E-011, E-009 | Sonnet | 14 §E-015 |
| 6 | E-021 CSC106 in Python and C | E-011 | Sonnet | 14 §E-021 |
| 7 | E-022 CSC104 web (schema owner) | E-021 | Sonnet | 14 §E-022 |

Frontend screens (Opus), each after its backend merges, following `13_FRONTEND_REDESIGN.md` and the reference screens in `docs/design/semester-redesign/`:

| Screen | After |
|---|---|
| V-005 Past paper (extracted items, check the split, sharing switch) | E-005 (merged) and E-010 for the switch |
| V-010 Reviewer evidence view in `/admin` (fills the reserved `data-slot="answer-evidence"`) | E-008 |
| V-006 Assignment (Guided / Help) | E-013 |
| V-011 Today "Start here" by exam priority; course page most-tested list and readiness | E-011 |
| V-007 Exams hub | E-020 |
| V-008 Mock CBT, V-009 Results | E-015 |

V-005's extraction review and confirmed-paper screens are complete. Its sharing switch follows the E-010 review.

## Notes per task (learned in the cloud run)

- **E-012:** restart from scratch. Keep V-003's notes layout; add citation chips validated in code against stored chunks and pages (D-30). Page numbers are not stored per chunk yet; E-012 owns adding them in `materials/extract.ts` and `chunk.ts`.
- **E-019:** touches `service.ts`, `types.ts`, `view.ts`, `next-action.ts` and `progress.ts`; nothing else should edit those while it runs. Cross-module links send the student to the other module's course; curricula are never mixed (D-24).
- **E-008:** the admin queue (V-004) already has sections and a reserved evidence slot. Teacher scope is one institution; only admins retire questions or grant teachers (D-31). Read `key_job_state` and `question_key_evidence` for the evidence view.
- **E-010:** P0. Opt-in only, no uploader identity, merges only between students who opted in, withdrawal rules per D-21. E-005 already honours `shared` contributions in `heldByOthers` and `isHeld`.
- **E-013:** a Help answer is stored at hint level 5 (E-005's practice already supports `assignment_help`). The "similar question" is a verified module question on the same concept (D-28). Leave room for the setting on Me (V-004 left a marked spot).
- **E-011:** D-23 defines exam weights and priority for the next-action policy. E-020 uses those weights for semester planning and implements the timetable proposals and manual exam dates agreed in D-36.
- **E-009:** P0. Replay mastery from the start and append a correction event (mastery never decreases except through REGRESSED, D-17). Also void attempts on retired questions. Test concurrency.
- **E-023:** merge visible past items into the start-of-session diagnostic and the top-up reload; stop a re-seed from overwriting a human-verified `expected_answer`.
- **E-015:** D-27: at least 10 verified items, weighted by exam weight, 67.5 s per item, server-enforced deadline, mock attempts count as transfer.
- **E-021, E-022:** the C sandbox (E-018) and Python sandbox exist; SQL runs through Python's sqlite3; JavaScript in QuickJS compiled to WebAssembly (D-26).

## Prompt to paste into a local agent

Replace `<TASK>`. It works for any task above.

```
You are the builder for <TASK> in the Tutorio repo. Work in this worktree only.
Start: `git merge --ff-only claude/eloquent-noether-03p3mw`, then `bun install`.
Spec: docs/14_PHASE_3G_BUILD_PLAN.md: the "Architect update" notes at the top of
section 3, section 1 (rules), section 2 (decisions), section 3 (contracts), the
<TASK> section in full, section 6 (file ownership). Also docs/15_LOCAL_HANDOFF.md
(rules and the notes for <TASK>), CLAUDE.md and docs/09_AGENT_WORK_PROTOCOL.md.
Edit only the files the plan gives <TASK>. If the plan is wrong or ambiguous, stop
and say so instead of guessing.
Non-negotiables: models produce evidence, code decides; untrusted text only through
fence(); no vendor model names outside the gateway config; everything tested with
the fake provider; a migration, if any, is the next number at merge.
Done means: `bun run typecheck`, `bun run lint`, `bun run test` green; db tests for
touched files green against a real Postgres; for UI, a 390px browser check in
TUTORIO_E2E_FAKE mode with screenshots. Commit in small conventional commits.
Don't edit docs; list doc changes in your handoff. Hand back with: Changed,
Verified (exact commands and results), Assumptions, Risks, Next.
```

## Before production (people, not code)

- Real model ids in `packages/ai/src/default-config.ts` and a real-model prompt run (Q-001, Q-002, `MODEL_SELECTION_RUNBOOK.md`).
- Human review of answer keys (Q-004) and of the generation benchmark for the new domains: `bun run bench:generation -- --domain communication,computing,social_studies,statistics` (G-009).
- E-017: 60 or more consented GST111 answers to at least 6 questions, double-marked, then `bun run --cwd packages/learning eval:rubric <csv>`.
- Fact cards for the factual courses: `bun run --cwd packages/learning facts:import <file>`.
- Pilot past papers and mark schemes; a person checks extraction on four papers.
- Second-semester credit units, the full CSC106 outline, PHY107 and PHY108 outlines.
- Production setup: `JOBS_SECRET`, a cron calling `POST /api/jobs/tick` every minute, migrations 0016 to 0022 (and later ones) applied before deploying, `bun run db:seed` for the UNILAG modules.
- Update CLAUDE.md: the gateway also has a CleanAPIs provider (the verifier tier), alongside OpenRouter and Gemini.
- The O-011 MVP go/no-go.
