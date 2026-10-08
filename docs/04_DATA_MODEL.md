# 04 — Data Model

## Core entities

### User
- id
- profile
- created_at
- preferences

### Course
- id
- user_id
- title
- description
- source_materials
- target_date
- status

### Concept
- id
- course_id/global curriculum id
- name
- description
- prerequisite_concept_ids
- difficulty

### LearningSession
- id
- user_id
- course_id
- target_concept_id
- state
- started_at
- completed_at

### LearningInteraction
- id
- session_id
- agent_role
- model
- input_reference
- output_reference
- latency
- token_usage
- cost_estimate

### Question
- id
- concept_id
- difficulty
- type
- prompt
- rubric
- answer_reference
- source

### Attempt
- id
- question_id
- student_id
- response
- correctness
- reasoning_quality
- assistance_level
- created_at

### ErrorDiagnosis
- id
- attempt_id
- error_type
- misconception_id
- explanation
- confidence

### Misconception
- id
- student_id
- concept_id
- description
- severity
- status
- evidence_count

### MasteryRecord
- id
- student_id
- concept_id
- state
- score/confidence
- evidence_count
- last_evaluated_at
- next_review_at

### LearningRecommendation
- id
- student_id
- concept_id
- action
- reason
- priority
- created_at
- accepted_at

### AgentDecision
- id
- session_id
- role
- decision
- evidence
- confidence
- model
- created_at

---

## Knowledge model

The knowledge model should represent:

```text
Student
  |
  +-- Concept A
  |     +-- mastery
  |     +-- evidence
  |     +-- misconceptions
  |     +-- review schedule
  |
  +-- Concept B
        +-- mastery
        +-- evidence
```

Do not store only one opaque "skill score."

---

## Mastery update

Conceptually:

```text
new_state =
  f(
    correctness,
    difficulty,
    novelty,
    assistance,
    reasoning_quality,
    prior_mastery,
    recency,
    transfer_performance
  )
```

Exact algorithm is an implementation decision and should be benchmarked rather than assumed.

---

## Auditability

Every mastery update should be traceable to the evidence that caused it.

Example:

```text
MASTERED
because:
- 3 independent correct attempts
- 1 novel transfer problem correct
- no hint above level 1
- performance retained after 7 days
```

This is preferable to an unexplained 0–100 score.
