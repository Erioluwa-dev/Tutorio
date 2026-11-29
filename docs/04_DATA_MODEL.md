# 04 — Data Model

Entities marked *(post-MVP)* can be deferred; the schema should not block adding them.

## Curriculum (seeded, shared by all students)

### Curriculum
- id
- slug (e.g. `recursion`; generated courses use `gen-<topic>-<goal>-<level>-<hash>`)
- title
- version
- status (`draft`, `reviewed`, or `generated` for courses built from a topic request, D-8)
- created_by (the student who triggered generation; null for authored seeds)
- created_at

Generated courses namespace every concept, question and misconception id with their slug, and each generated question is its own variant group.

### CurriculumAlias
- key: a request key `normalized topic|goal|level`, both as typed and as canonicalized by the planner
- curriculum_id

A request whose key is already aliased reuses that course with no model calls. The first alias for a key wins.

### Concept
- id
- curriculum_id
- name
- description
- prerequisite_concept_ids
- difficulty

Concepts belong to a curriculum, not to a student's course. A course references a curriculum.

### Question
- id
- concept_ids (one or more)
- variant_group (questions in the same group test the same thing; retry/transfer pick a different group)
- difficulty
- answer_type (`multiple_choice`, `exact_value`, `free_text`, `code`)
- prompt
- expected_answer (for `multiple_choice` / `exact_value`, or expected stdout for `code`)
- language (`python` or `c`, default `python`; for `code` answers: the language the student writes and the sandbox runs)
- code_input (optional stdin text for a `code` answer, at most 2000 characters)
- code_files (optional map of virtual file name to content for a `code` answer; flat names, at most 5 files and 8000 characters in total)
- rubric (for `free_text`; structured, see below)
- authored_hints (levels 1–3, optional)
- is_transfer (eligible as a novel transfer item)
- source (`authored` in MVP)

### Rubric (free-text questions)
Grades the ideas in an answer, not its wording, so students can phrase the same understanding in their own way.
- profile: how this kind of answer is judged in any subject (`explain_concept`, `worked_solution`, `written_piece`, `code`, `apply_scenario`)
- must_include: the 1–6 ideas a full answer contains (`id`, `description`)
- common_mistakes: wrong ideas to look for (`id`, `description`, optional `misconception_id` from the concept's catalog)
- no_credit: examples of answers that sound plausible but earn nothing
- partial_min: criteria needed for `partially_correct`

The Evaluator only returns a verdict per criterion (`met`, `partly_met`, `not_met`) and the mistakes present; code (`gradeFromRubric`) turns that into the outcome:
- `correct`: every criterion met and no mistake present
- `partially_correct`: at least `partial_min` points (learning mode counts `partly_met` as half; exam mode counts it as nothing, and any stated mistake forfeits partial credit)
- `incorrect`: otherwise
- `insufficient_evidence`: the verdict skips a criterion, the answer cannot be judged, or confidence stays low after one escalation

A mistake linked to a catalog misconception becomes the attempt's diagnosis without an Error Analyzer call.

### MisconceptionType
- id
- concept_id
- description
- indicators (answer patterns that suggest it)

The catalog of known misconceptions per concept. The Error Analyzer may only reference ids from this table.

## Student data

### CourseGenerationAttempt
- id
- user_id (deleted with the user)
- created_at

Before model work starts, a transaction locks the student's user row, counts attempts in the last 24 hours, and reserves a slot if fewer than five exist. Failed, refused, and planner-canonicalized requests consume attempts; known request aliases reuse courses without a reservation or model call. The lock is released before provider work. Migration 0008 backfills existing generated curricula so upgrading preserves their quota usage.

### User
- id
- profile
- created_at
- preferences

### Upload and photo quota reservations

`material_upload_log` holds `id`, `user_id`, original `size_bytes`, and `created_at` for each reserved upload. `working_photo_attempt` holds only `id`, `user_id`, and `created_at`. Both are deleted with the user and contain no file name, image, transcript or extracted text.

Reservations are written under a user-row lock before external work and survive failures and file deletion. Uploads enforce file and byte limits together; photos use a separate count limit. Entries stop counting exactly 24 hours after reservation. Migration 0012 backfills photo usage once per legacy transcription trace rather than per provider failover.

### Course
A student's learning goal (PRD FR-002).
- id
- user_id
- curriculum_id
- self_reported_confidence
- level (optional)
- target_date (optional)
- status
- source_materials *(post-MVP)*

### LearningSession
- id
- user_id
- course_id
- target_concept_id
- state (see state machine in `02_SYSTEM_ARCHITECTURE.md`)
- started_at
- completed_at

### Attempt
- id
- session_id
- question_id
- user_id
- response
- self_reported_confidence (`low` / `medium` / `high`)
- max_hint_level (highest hint level used on this question, 0–5)
- outcome (`correct`, `partially_correct`, `incorrect`, `insufficient_evidence`)
- reasoning_quality (free-text answers only)
- working (optional JSON record of submitted maths steps and checker verdicts)
- graded_by (`deterministic` / `llm`)
- created_at

### HintEvent
- id
- attempt_id (or session_id + question_id before submission)
- level (1–5)
- content
- created_at

### ErrorDiagnosis
- id
- attempt_id
- error_type (`conceptual`, `procedural`, `interpretation`, `careless`, `syntax_format`, `unknown`)
- misconception_type_id (nullable; must exist in MisconceptionType)
- explanation
- confidence

### StudentMisconception
A misconception observed in one student.
- id
- user_id
- misconception_type_id
- status (`active`, `resolved`)
- evidence_count
- first_seen_at
- resolved_at

### MasteryRecord
Current state per student per concept.
- id
- user_id
- concept_id
- state
- evidence_count
- last_evaluated_at
- next_review_at (7 days after PROFICIENT, then 21 and 60 days after each passed review)

### MasteryEvent
Append-only audit trail. Every change to a MasteryRecord writes one.
- id
- user_id
- concept_id
- from_state
- to_state
- rule (which rule fired)
- evidence_attempt_ids
- created_at

### LearningRecommendation
- id
- user_id
- session_id
- concept_id
- action
- reason
- priority
- created_at
- accepted_at

### AgentRun
One row per agent invocation. Merges the original `LearningInteraction` (telemetry) and `AgentDecision` (decision), which duplicated each other.
- id
- session_id
- trace_id
- role
- tier
- provider
- model
- status (`succeeded`, `failed`, `invalid_output`, `timed_out`)
- input_reference
- output (validated structured output, null on failure)
- confidence
- latency_ms
- token_usage
- cost_estimate
- created_at

---

## Knowledge model

```text
Student
  |
  +-- Concept A
  |     +-- mastery (MasteryRecord)
  |     +-- evidence (Attempts, MasteryEvents)
  |     +-- misconceptions (StudentMisconception)
  |     +-- review schedule (post-MVP)
  |
  +-- Concept B
        +-- mastery
        +-- evidence
```

Do not store only one opaque "skill score."

---

## Mastery rules (MVP)

These are the initial rules. They are explicit so they can be benchmarked and changed; they are not assumed correct.

Definitions:
- **independent attempt:** `max_hint_level` ≤ 1
- **counts as evidence:** outcome is `correct`, `partially_correct`, or `incorrect`; `insufficient_evidence` never moves mastery

| State | Rule |
|---|---|
| UNKNOWN | no evidence |
| INTRODUCED | concept taught or attempted, no correct attempt yet |
| DEVELOPING | at least 1 correct attempt (any hint level ≤ 4) |
| PROFICIENT | at least 2 independent correct attempts from different variant groups, including at least 1 transfer item, and the latest attempt on the concept is not `incorrect` |
| MASTERED | PROFICIENT plus an independent correct attempt at least 7 days after the attempt that made it PROFICIENT |
| REGRESSED | was PROFICIENT or MASTERED, then 2 consecutive incorrect attempts (a single failed review does not regress; keys can be wrong) |

Additional rules:
- An attempt with `max_hint_level` = 5 never counts toward an increase. After one, the concept cannot increase until the student independently solves a fresh question.
- Diagnostic attempts count as evidence like any other attempt.
- `partially_correct` and `insufficient_evidence` attempts are ignored when evaluating streaks (REGRESSED) and the "latest attempt" check; they neither extend nor break a run of incorrect attempts.
- Level-5 lockout also applies to earlier history: correct attempts made before a `max_hint_level` = 5 attempt stop counting toward an increase until an independent correct attempt occurs after it; once that happens, earlier evidence counts again.
- REGRESSED returns to PROFICIENT only by satisfying the PROFICIENT rule again using attempts made after the regression point. Otherwise it stays REGRESSED and never drops to DEVELOPING or lower.
- A concept's state never decreases except via REGRESSED.
- Every state change writes a MasteryEvent naming the rule and the attempts.

---

## Auditability

Every mastery update must be traceable to the evidence that caused it.

Example (MVP):

```text
PROFICIENT
because:
- 2 independent correct attempts (variant groups base-case-2, base-case-5)
- 1 transfer problem correct
- no hint above level 1
```

This is preferable to an unexplained 0–100 score.
