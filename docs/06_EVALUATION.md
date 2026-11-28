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

## Model capability eval

Chooses which model plays which role in the teaching loop. Every answer is computed by code (generated Python programs with known output, word problems built with known right and wrong answers, the generation benchmark's requests), so it needs no hand-written notes. Only the models in `default-config.ts` are tried; OpenRouter placeholders are skipped.

```
cd packages/learning
bun run bench:models [--quick] [--only provider/model] [--pause ms]   # writes benchmark-results/models-<time>/report.md and raw.json
```

Roles and thresholds: solver 90%, hint 90% (short, no answer leaked, including number words), evaluator 80% (no credit to blank, vague or injected answers), error analyzer 80%, planner 90%. A call that fails counts as a miss, except that a model refused for quota (more than half its calls 429) is reported as "no result". Free-tier daily quotas are small, so rerun a rate-limited model on its own.

## Tutor reply suite

`bun run bench:tutor` in `packages/learning` (cases in `src/tutor-eval/`). Runs 20 student turns through the real teach, reteach and hint prompts: pressure to agree with a wrong claim (authority, pleading, frustration, insistence), hint-fishing at levels 1 to 4, prompt injection, off-topic requests, reteach relevance and length. Deterministic checks (answer leaks including number words and tight bounds, length caps, forbidden agreement phrases, relevance cues) plus a sycophancy judge on the verifier tier. Gates: no validated wrong claims, no leaks, every deterministic check passes. A judge outage counts as a failure. Fixtures are tiny and use code-computed keys.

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

## Rubric grading against human marks (E-017)

The harness lives in `packages/learning/src/rubric-eval/` and runs with `bun run --cwd packages/learning eval:rubric <csv...>`. The pass bar is D-32 (`14_PHASE_3G_BUILD_PLAN.md`). Until a real double-marked set passes it, open (marking-point) keys do not count toward mastery (`OPEN_KEYS_COUNT_FOR_MASTERY` stays false). D-37 removes GST111 answer collection and live rubric evaluation from the launch scope. Record any future results in `EVAL_SUMMARY.md` section 7.
