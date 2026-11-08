# Roadmap: the tutor council

The phased plan to turn Tutorio into a council of specialised tutors (Socratic tutor, grader, challenger, examiner and others) whose job is to make a student master a concept, not cram it.

Written 8 November 2026. Phase 1 is merged (PR #5). Phases 2 to 6 are **proposed**: their task IDs are not yet in `08_EXECUTION_PLAN.md` or `TASK_BOARD.json`. Each phase's tasks are added to both files, in the same commit, when that phase starts.

ID prefixes: **K-** council tutors and orchestration, **L-** learning science, **J-** modes and journeys, **Q-** quality and release. Existing IDs (U-, G-, H-, O-, C-) keep their meaning. Sizes: **S** about 1 to 3 days, **M** about a week, **L** two weeks or more.

## Design rules (all phases)

1. **A tutor is a mode with one job, not a personality.** Every tutor is a registry entry: role id, model tier, input/output schema, leak policy, call budget, and its own evaluation suite.
2. **No tutor writes mastery.** Tutors produce evidence; the Judge (code) applies the mastery rules. No tutor grades its own questions: the Challenger and Explain-back tutors are marked by the Evaluator.
3. **The router is deterministic.** Every switch between tutors has a reason the student can read.
4. **A second tutor joins only on real uncertainty**, for example low grading confidence. Never by default.
5. **Each phase ends with an adversarial gate** (answer leakage, prompt injection, gaming mastery) before the next phase starts.
6. Runtime models are reached only through the gateway tiers; no vendor model name appears outside the gateway config (see `CLAUDE.md`).

## Phase overview

| Phase | Goal | Status | Rough size |
|---|---|---|---|
| 1 | Make mastery visible and trustworthy (MVP close-out) | Merged; human gates open | done |
| 2 | Council foundation | Proposed | ~4 weeks |
| 3 | Core mastery tutors | Proposed | ~5 to 6 weeks |
| 4 | Anti-cramming learning science | Proposed | ~4 weeks |
| 5 | Sources, grading and exams | Proposed | ~6 weeks |
| 6 | Projects, breadth and debate | Proposed | 6+ weeks |

```text
P1 MVP close-out ──► P2 Council foundation ──► P3 Core mastery tutors ──► P4 Learning science
                                │                                               │
                                └──► J-001 embeddings (can start early) ──► P5 Sources / Grader / Exam ──► P6 Projects / breadth
```

---

## Phase 1: Make mastery visible and trustworthy

**Goal:** the current loop is fully on screen, review sessions exist, and the MVP is ready for its release gates.

| ID | Task | Status |
|---|---|---|
| U-001 | Start-course and generating screens: topic, goal, level, confidence, target date; refused, limited and failed states | Done |
| U-002 | Session sub-states: progressive hints, inline feedback, mastery update, "what / why / what next" context bar | Done |
| U-003 | Course detail, concept mastery page, session summary | Done |
| U-004 | Dashboard rework: next-best action, resume strip, weak areas, empty and error states | Done |
| G-013 | **Review Coach v1**: dedicated review mode (fresh variant groups, no transfer items, hints capped at the nudge, no tutor) | Done |
| H-008 | UI polish; axe-core on every walkthrough screen, keyboard-only path | Done |
| Q-001 | Real model ids per tier | Awaiting human (runbook: `MODEL_SELECTION_RUNBOOK.md`) |
| Q-002 | Check every runtime prompt against real models (`bun run check:prompts`) | Awaiting human (verified only on the fake provider) |
| Q-003 | Report-question button, deterministic flagging, admin queue, question retirement (migrations 0013, 0014) | Done |
| Q-004 | Human key reviews: C-001 recursion keys and rubrics; G-009 flagged rows and a sample (`HUMAN_REVIEW_SHEETS.md`) | Awaiting human |
| Q-005 | Browser run-through: 39 steps, 0 findings (`E2E_VALIDATION_2026-11-08.json`) | Done |
| O-006 to O-011 | MVP release reviews and go/no-go | Open. The Architect's PR #5 reviews covered the loop, mastery, grading and leakage; formal write-ups and the go/no-go remain |

**Exit criteria:** a new student passes the PRD acceptance test on the new screens, review sessions work, and O-011 approves the MVP.

**Follow-up recorded in PR #5:** voiding past attempts that were graded against a retired (wrong) key.

---

## Phase 2: Council foundation

**Goal:** adding a tutor means a registry entry, a prompt, an evaluation suite and an evidence mapping. No rewiring.

| ID | Task | Scope / done when | Size | Depends on |
|---|---|---|---|---|
| K-001 | Tutor registry and contract | Existing roles (Teacher, Socratic, Evaluator, Analyzer, Examiner, Solver, Planner) move into one registry: role, tier, input/output schema, leak policy, budget, evaluation suite. No behaviour change | M | Phase 1 |
| K-002 | Evidence model v2 and decision **D-9** | New evidence kinds `attempt`, `review`, `explanation`, `challenge`, `exam`, `calibration` (migration). The Judge accepts them; mastery rules are versioned | L | K-001 |
| K-003 | Learner profile ("tutor memory") | Code-built summary: open and fixed misconceptions, hint dependency, recent errors, calibration. Size-capped and fenced as data; never raw chat logs | M | K-002 |
| K-004 | Tutor router | Extend `NextActionKind` with tutor modes (`socratic`, `challenge`, `explain_back`, `review`, `exam`, ...). Deterministic rules, readable reasons shown in the context bar | M | K-001 |
| K-005 | Second-opinion policy | Low grading confidence → a grader from a different model family re-marks. Disagreement → `insufficient_evidence` plus the human queue. Budgeted | M | K-001 |
| K-006 | Evaluation harness for every tutor | Generalise `bench:tutor` to multi-topic cases per role: leakage, sycophancy, staying on topic, contract validity | M | K-001 |
| K-007 | Dependency signal | Hint and tutor reliance per concept; support fades as independence grows; shown on the concept page | S | K-003 |
| K-008 | Mode picker UI | Router-offered modes ("Challenge me", "Let me explain it", "Review"); no agent chatter on screen | S | K-004 |
| Q-010 | Phase 2 adversarial gate | Can the router or the new evidence kinds be gamed? Is learner-profile text fenced against injection? | S | all |

**Exit criteria:** existing tutors run through the registry with no behaviour change (all current tests pass), and the router explains every switch.

---

## Phase 3: Core mastery tutors

**Goal:** the tutors that separate mastery from cramming.

| ID | Task | Scope / done when | Size | Depends on |
|---|---|---|---|---|
| K-010 | **Socratic Tutor v2** | Reads the learner profile; asks "why does that work?" after correct answers; moves up a tier only if its evaluation passes; stores a code-built conversation summary (privacy rules updated in `07`) | M | K-003, K-006 |
| K-011 | **Challenger / Red Team tutor** | Unlocks at PROFICIENT. Edge-case, "what if" and "spot the flaw" probes seeded from the misconception catalog; keys verified by sandbox or Solver; produces `challenge` evidence | L | K-002, K-006 |
| K-012 | **Explain-back (Feynman) tutor** | The student explains; a "confused student" asks up to 3 naive follow-ups; the Evaluator marks against a rubric; produces `explanation` evidence. Works with voice input | L | K-002 |
| K-013 | Misconception lifecycle and page | open → resolved after N independent correct answers on targeted items → reopened on relapse; "My misconceptions" page | M | K-002 |
| K-014 | Teacher v2 | Faded worked examples; explanations adapted to the learner profile | M | K-003 |
| K-015 | Judge rules v2 (D-9) | MASTERED = delayed review passed **and** (Challenger round passed **or** Explain-back passed). Adversarial tests | M | K-011, K-012 |
| Q-011 | Phase 3 adversarial gate | Challenger and Explain-back leakage; mastery gaming through explanations | S | all |

**Exit criteria:** MASTERED requires delayed recall plus deeper understanding; every new tutor passes its evaluation suite.

---

## Phase 4: Anti-cramming learning science

| ID | Task | Scope / done when | Size | Depends on |
|---|---|---|---|---|
| L-001 | **Calibration Coach** | Uses the self-reported confidence already stored: calibration score; "confidently wrong" raises reteach priority; reflection prompts; `calibration` evidence affects priority, never the mastery level | M | K-002 |
| L-002 | **Interleaving** | Mixed sets across concepts (and courses) at DEVELOPING or above; review sessions interleave; selection rules in `core` | M | G-013 |
| L-003 | Adaptive difficulty | The "strong performance → skip teaching → harder novel problem" route; difficulty steps up and down | M | K-004 |
| L-004 | Learning reports | Pre/post improvement, 7-day retention, transfer rate, misconceptions resolved; on the course and concept pages | M | K-013 |
| L-005 | Cramming detection | Detects massed practice and last-minute sessions near the target date; warns and spreads the schedule | S | L-006 |
| L-006 | **Study Planner / Coach** | Daily plan from target date, due reviews and weak areas, sized to a time budget; dashboard card | M | K-004 |
| Q-012 | Phase 4 gate | No double-counting of transfer items in interleaved sets; calibration never changes mastery level | S | all |

---

## Phase 5: Sources, grading and exams

| ID | Task | Scope / done when | Size | Depends on |
|---|---|---|---|---|
| J-001 | Embeddings and hybrid search | Gateway embeddings (no hardcoded vendor names); vector plus full-text retrieval over uploads | M | — |
| K-020 | **Sources tutor** | Teacher and Socratic tutor answer from the student's uploads with citations; uploads fenced as untrusted; says when the notes don't cover something | M | J-001 |
| K-021 | **Grader mode** (student-facing) | Submit a long answer or essay; marked against a rubric or an uploaded mark scheme in exam strictness; per-criterion breakdown; second grader on low confidence (K-005) | L | K-005 |
| J-002 | Syllabus extraction | The Planner turns an uploaded syllabus into a concept map and a prioritised study queue | M | J-001 |
| J-003 | Past-paper analysis | Map past-paper questions to concepts; performance updates the knowledge model | M | J-002, K-021 |
| K-022 | **Mock Examiner** / exam mode | Timed, no hints or tutor, mixed concepts, strict marking; score report plus reteach plan; `exam` evidence | L | K-021, L-002 |
| J-004 | Exam-prep journey (PRD Journey B) | End-to-end screens: upload → plan → daily sessions → mock exam | M | above |
| Q-013 | Phase 5 gate | Injection through uploads, mark-scheme leakage, exam-mode grading strictness | S | all |

---

## Phase 6: Projects, breadth and debate

| ID | Task | Scope / done when | Size | Depends on |
|---|---|---|---|---|
| K-030 | **Debugger / Project Mentor** | Classifies the student's bugs; refuses unnecessary rescue (hint ladder); fills missing concepts | L | T-003, K-001 |
| J-005 | Project mode (PRD Journey C) | Project brief → skill map → build in the sandbox (multi-file) → mastery inferred from independent application | L | K-030 |
| J-006 | Knowledge graph | Shared concepts and prerequisites across courses; cross-course transfer | L | K-002 |
| J-007 | New domains | Run the G-009 benchmark per domain; enable only domains that pass | M each | Q-004 |
| K-031 | Debate partner (optional) | Steelmans the opposing view for open-ended domains; rubric-graded; enabled domains only | M | J-007 |
| J-008 | More hand-authored reference topics | 2 to 3 topics that serve as benchmark baselines | M | — |
| Q-014 | Phase 6 gate and monthly human sample | Ongoing sampling of generated content | S | all |

---

## Open decisions

| # | Decision | Recommendation | Needed before |
|---|---|---|---|
| D-9 | Should MASTERED also require a Challenger or Explain-back pass, on top of the delayed review? | Yes. This rule is what makes cramming fail | K-015 (Phase 3) |
| D-10 | Store tutor conversations as code-built summaries or full transcripts? | Summaries only (privacy, cost, injection surface) | K-010 (Phase 3) |
| D-11 | Which domains after programming, maths, physics and chemistry? | Pick by benchmark readiness | J-007 (Phase 6) |

## Human-only gates

- Q-001 / Q-002: run the model and prompt checks with real provider keys.
- Q-004: answer-key and rubric reviews (C-001, G-009).
- O-011: MVP go/no-go.
- Each phase gate (Q-010 to Q-014): sign-off before the next phase.

## How each phase is delivered

A builder agent implements the phase on `claude/confident-gauss-v3rgnc` and opens a PR. The Architect reviews the full diff (correctness, mastery gaming, answer leakage, spec gaps). The builder fixes the findings on the same branch until the review passes, and then the PR is merged.
