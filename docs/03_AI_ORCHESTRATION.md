# 03 — AI Orchestration & Agent Protocol

## Goal
Define a reliable learning protocol rather than a collection of chat personalities.

This document covers **runtime** AI: what the product calls while a student learns. For the coding agents that build the product, see `09_AGENT_WORK_PROTOCOL.md`.

## Agent roster

| Role | MVP? | Implementation |
|---|---|---|
| Diagnostician | yes | deterministic rules over bank-question results |
| Teacher | yes | LLM (`standard`) |
| Evaluator | yes | deterministic for exact answers; LLM (`standard`) for free-text reasoning |
| Error Analyzer | yes | LLM (`standard`), constrained to the concept's misconception catalog |
| Judge | yes | deterministic mastery rules (`04_DATA_MODEL.md`) |
| Planner | yes | LLM (`reasoning`): domain check and concept map for a topic request (D-8) |
| Examiner | yes | selects bank items; for generated courses, LLM (`standard`) writes questions per concept (D-8) |
| Solver | yes | LLM (`standard`): answers generated questions without seeing their keys; disagreeing keys are discarded |
| Socratic Tutor | yes | T-012, `fast` tier (role `tutor.socratic`) |
| Red Team | no | post-MVP |

### Diagnostician
Purpose: determine what the student knows before teaching.

Inputs:
- target topic
- prerequisite map (from seeded curriculum)
- student history

Outputs:
- concept evidence
- likely gaps
- confidence
- recommended starting concept

### Teacher
Purpose: explain a specific concept at the student's demonstrated level, and produce hints at a requested hint level.

Rules:
- Never assume mastery from passive acknowledgement.
- Never reveal the answer to the active question above the current hint level.
- End with an attempt/check.

### Evaluator
Purpose: grade an attempt.

Outputs `outcome` (`correct`, `partially_correct`, `incorrect`, `insufficient_evidence`) and, for free-text answers, `reasoning_quality`. Exact-answer questions never go to an LLM.

For free text, the LLM does not pick the outcome. It returns a verdict per rubric criterion, the common mistakes present, and whether the answer can be judged at all; `gradeFromRubric` computes the outcome. Its prompt carries universal marking rules (judge meaning not wording, accept any valid method, don't reward length, ignore spelling unless writing is assessed), guidance for the rubric's profile, and the grading mode (`learning`, or the stricter `exam` for exam preparation).

### Examiner
Purpose: provide valid assessment items and test independent performance.

Rule:
Use novel variations (a different variant group) to test transfer.

### Error Analyzer
Purpose: classify why an answer failed.

`error_type` categories (canonical; the PRD references this list):
- conceptual
- procedural
- interpretation
- careless
- syntax_format
- unknown

"Insufficient evidence" is an evaluation `outcome`, not an error type.

When the error matches a known misconception in the concept's catalog, return its id. Otherwise return `null` with a description; never invent catalog ids.

### Socratic Tutor (T-012)
Purpose: make the student reason rather than consume answers.

Rule:
Prefer questions and hints over direct solutions.

The student opens "Ask the tutor" on a teaching, practice, feedback, re-teach or prerequisite screen. Each message is one budgeted `fast` call carrying the concept, the current question and its key (so guidance is correct), the conversation so far and the message, all fenced as data. A reply that contains the current answer is replaced with a pointer to the hint ladder. The tutor never grades, never changes state or mastery, and nothing it says is stored.

### Red Team (post-MVP)
Purpose: search for failure boundaries in the student's understanding.

### Judge
Purpose: synthesize evidence and update mastery.

The Judge does not vote on agent opinions. It applies the mastery rules to recorded evidence. In the MVP it is code, not an LLM.

---

## Orchestrator policy

1. Read current student state.
2. Identify the learning objective.
3. Determine the smallest intervention that could produce progress.
4. Select the necessary agent(s).
5. Select model tier based on task complexity.
6. Run the interaction.
7. Validate structured output.
8. Update knowledge state.
9. Determine next action.

In the MVP, steps 1–5 and 8–9 are deterministic code.

---

## Example routing

### New topic
Diagnostician → Teacher → Practice → Evaluator → Transfer item

### Wrong answer
Evaluator → Error Analyzer → Teacher (targeted reteach) → Retry with a different variant

### Repeated wrong answers (2 on the same concept)
Error Analyzer → prerequisite check → targeted reteach → easier transfer problem

### Strong performance
Skip teaching → harder novel problem

### Exam preparation (post-MVP)
Examiner → Error Analyzer → prioritized reteach → Examiner

---

## Evidence rules

A mastery claim should have:
- question/attempt evidence
- evaluation result
- concept mapping
- difficulty
- assistance level
- confidence

A single correct answer never creates PROFICIENT or MASTERED state.

---

## Assistance policy

The hint ladder (levels 0–5) is defined in `01_PRD.md` FR-007. Escalate one level at a time.

After a level-5 (full solution) hint, require a fresh independent problem before increasing mastery.

---

## Runtime model routing policy

Application code requests a **tier**; configuration maps each tier to a provider and model. Initial providers are OpenRouter and Google Gemini, configured as ordered failover lists per tier (see D-7 in `02_SYSTEM_ARCHITECTURE.md`). Anthropic models are not used at launch. No code outside the gateway names a vendor model.

### `fast`
Use for:
- classification and extraction
- short hints (levels 1–2)
- formatting/normalizing student input

### `standard`
Use for:
- teaching explanations
- analogous examples and partial solutions (hint levels 3–4)
- rubric-based grading of free-text reasoning
- error analysis

### `reasoning`
Use only on escalation:
- Evaluator confidence below threshold
- repeated failure on the same concept
- ambiguous error diagnosis

If the escalated call is still low-confidence, record `insufficient_evidence` rather than guessing.

### Complexity routing (D-39)

The planner labels each task (a concept in a course plan) `light`, `normal` or `hard`. Code maps the label to a tier in one function, `tierForComplexity` in `packages/learning/src/complexity.ts`:

| Label | Tier |
|---|---|
| `light` | `fast` |
| `normal` | `standard` |
| `hard` | `reasoning` |

Rules:
- Code decides the tier. The model never names a tier or a model; a missing label, or any value other than the three, is treated as `normal`.
- The label applies only to the roles that write content for a task (question writing and template authoring today). Every other role keeps the tier its call site names.
- The planner and the notes editor start on `reasoning` whatever the label (`tierForRole` in `tier-routing.ts`).
- The `verifier` tier and every grading, solving or checking role are never routed by the label, so a cheaper label cannot make checking looser.
- A job that runs low on credits may step a call down from `reasoning` to `standard` (A-008). That step-down is separate from the label and never applies to verification.

Do not route a role to a cheaper tier merely because it is cheaper. A tier change for a role must pass the evaluator benchmark in `06_EVALUATION.md`.

---

## Multi-agent debate policy

Do not run a council round by default. Not in MVP.

Only invoke multiple agents when:
- ambiguity is high
- the decision has meaningful consequences
- one agent cannot independently resolve the issue
- disagreement is useful

For routine learning interactions, one or two specialized agents are enough.

---

## Agent output requirements

Every agent returns (canonical contract, also referenced by `02_SYSTEM_ARCHITECTURE.md`):
- `result` — role-specific structured payload
- `evidence` — references to attempts/questions/curriculum items used
- `confidence` — 0–1
- `identified_uncertainties` — list of strings
- `recommended_next_action` — enum value or `null`

The system preserves the evidence trail.

---

## Anti-patterns

Do not:
- ask every agent the same question
- make agents produce long essays
- use model identity as personality
- treat majority vote as truth
- let the Teacher grade its own questions
- update mastery from conversation sentiment
- reveal final answers too early
- let an LLM write mastery state directly
