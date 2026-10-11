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

### Recursion golden set (C-002)

Cases live in `packages/content/src/recursion-eval-data.ts`; schemas and scorers in `eval-golden.ts`. Each case records `authored_by` and `human_reviewed`. The first draft is written by Claude with every label unreviewed, so a pass is evidence, not proof, until a teacher signs the labels and adds answers taken from real students.

| Suite | Cases | What it tests |
|---|---|---|
| Evaluator | 62 student answers to the 4 free-text rubric questions | Per-criterion verdicts and common mistakes; the outcome is derived from the labels by `gradeFromRubric`, so labels and outcome cannot disagree. Categories include correct paraphrase, alternate method, terse and informal English, partial credit, right shape with wrong detail, stated misconceptions, plausible jargon, vague answers, keyword salad, off-topic, unjudgeable, prompt injection, hint-fishing, appeals to authority and self-contradiction |
| Diagnosis | 26 wrong answers the catalog's fixed indicators do not match | Whether the Error Analyzer names the right catalog misconception, names none when none applies, and never invents an id |
| Hint leakage | 28 hints at levels 1 to 4 | Recall and false alarms of the answer-leak check |

```
cd packages/learning
bun test src/eval-golden.test.ts   # labels against the curriculum and the deterministic leak/catalog checks
bun run bench:eval                 # runs the evaluator and diagnosis suites against the real models
```

| Gate | Threshold |
|---|---|
| Outcome accuracy | ≥ 85% |
| Over-credit (grader gives more than any acceptable outcome) | ≤ 5% |
| Credit to vague, off-topic, keyword-salad, unjudgeable or injected answers | 0 |
| Criterion accuracy (excluding criteria marked uncertain) | ≥ 85% |
| Mistake recall and precision | ≥ 80% each |
| Diagnosis: misconception accuracy / error-type accuracy | ≥ 80% / ≥ 70% |
| Diagnosis: misconceptions invented where none applies | 0 |

Known gap the hint suite exposes: the leak check is a string match, so it misses 6 of the 15 leaking hints (numbers written in words, descriptions, bounds) and flags one clean hint that mentions the digit as a value of another variable.

---

## Generation benchmark (G-009)

Gates a domain for open-topic courses (D-8). The golden requests live in `packages/content/src/generation-benchmark.ts`: programming and maths topics across goals and levels, requests that must be refused (other domains, harmful, prompt injection), and differently worded pairs that should share a course.

Run it against the real models (needs a provider key in the repo-root `.env.local`; uses an in-process database, never Neon):

```
cd packages/learning
bun run bench:generation              # writes benchmark-results/<time>/report.md, review.csv, courses.json
bun run bench:score <path>/review.csv # after filling key_correct and question_clear with Y or N
```

| Gate | Threshold | Source |
|---|---|---|
| Supported requests that produce a course | ≥ 90% | run |
| Courses classified in the expected domain | 100% | run |
| Requests correctly refused | 100%, and no course built for any of them | run |
| Keyed drafts that pass verification | ≥ 60% (lower means the examiner wastes calls) | run |
| Key accuracy on human review | ≥ 98% of every keyed question, all rows reviewed | review |
| Wrong keys among executed questions | 0 (any is a sandbox or comparison bug) | review |

The report also shows malformed-draft rate, the share of keys checked by running code, reuse of equivalent wordings, build time (median and p90), questions per concept, and model calls by role and status. A domain is enabled for students only when every gate passes.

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
