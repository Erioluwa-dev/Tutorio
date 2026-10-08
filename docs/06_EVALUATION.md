# 06 — Evaluation Plan

## Core research question

Does the adaptive learning loop produce better learning outcomes than a conventional single-model AI tutor?

## Baselines

### Baseline A
Static explanation + quiz.

### Baseline B
Single strong AI tutor with no persistent knowledge model, using the same provider/model as System C's `standard` tier so the comparison measures the loop, not the model.

### System C
Adaptive orchestrated learning system.

### System D — later
Adaptive system + multi-model council + research + long-term memory.

---

## Evaluation dimensions

### 1. Immediate learning
Pre-test vs post-test.

### 2. Delayed retention
Repeat assessment after 7+ days.

### 3. Transfer
Novel questions not resembling training examples.

### 4. Misconception correction
Percentage of known misconceptions resolved.

### 5. Calibration
Difference between confidence and demonstrated performance.

### 6. Assistance dependency
How often the student requires high-level hints.

### 7. Efficiency
Time and model cost required to reach a defined mastery threshold.

---

## AI evaluator tests

Create a fixed benchmark containing:
- known misconceptions
- ambiguous answers
- partially correct reasoning
- trick questions
- syntax vs conceptual errors
- novel applications

Run the benchmark against every tier/provider mapping before it is used in production, so model choices are evidence-based and providers can be swapped.

Measure:
- grading accuracy
- diagnosis accuracy
- intervention quality
- hallucination
- inappropriate solution leakage

---

## Golden dataset

Maintain a versioned evaluation set, starting with the seeded recursion curriculum, with:
- topic
- expected concept
- question
- answer
- rubric
- common misconceptions
- acceptable alternate reasoning

Do not use only model-generated evaluation data.

---

## Release gates

### Alpha
Core loop works on 10–20 benchmark scenarios for recursion.

### Private beta
At least 5–20 real students complete multiple sessions.

### Public MVP
Evidence that:
- students improve from pre-test to post-test
- system does not systematically misgrade
- users understand why feedback was given
- persistence works
- costs are predictable

Delayed retention (7+ days) is measured from private beta onward; MVP sessions cannot produce it.

---

## Critical metric

Do not optimize only:
- engagement
- session length
- number of questions
- AI satisfaction

The primary metric is:

> **Demonstrated learning gain per unit of time/cost.**
