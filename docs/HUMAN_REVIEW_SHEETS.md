# Human review sheets (Q-004)

Status: **awaiting human review**. The sheets are prepared; no key or rubric has been reviewed by this work.

All sheets use the benchmark review columns (`course, concept, question_id, kind, verified_by, prompt, options, key, hints, key_correct, question_clear, notes`). Fill `key_correct` and `question_clear` with Y or N, and say why in `notes` for every N. `bench:score` scores any of them.

## C-001: recursion keys and the four rubrics

```sh
cd packages/learning
bun run review:sheets recursion        # writes benchmark-results/review-sheets/recursion-keys.csv and recursion-rubrics.md
```

- `recursion-keys.csv`: all 61 questions with their keys. For multiple choice the key is the option id, so read it against the options column. Code answers: run the program in the prompt and compare with the key rather than trusting your reading.
- `recursion-rubrics.md`: each free-text rubric on its own, with questions to answer about fairness, completeness and whether each listed mistake maps to the right misconception.
- Score the keys: `bun run bench:score benchmark-results/review-sheets/recursion-keys.csv`. The curriculum stays `draft` until every key is Y and every rubric is accepted.

## G-009: the rows the model review flagged, plus a random sample

The model review (`review.model.csv`) is an untracked benchmark output; it is not in the repository. With that file:

```sh
bun run review:sheets sample path/to/review.model.csv --n 30 --seed 1
```

This writes `generation-sample.csv` with every row the model review marked wrong (it found 8 in 408) plus 30 random other rows, in a fixed order for a given seed. The model's verdicts are removed from the verdict columns and kept in `notes`, so the reviewer starts from a blank judgement. Score it with `bun run bench:score`. The gate is key accuracy at or above the threshold in `GATES` (`packages/learning/src/benchmark.ts`) with every sampled row reviewed and no wrong key among executed questions.

## Reviewer guidance

- Judge the key against the question as a student sees it, including options and any code, not against the model's notes.
- Mark `question_clear` N for ambiguity even when the key is defensible; ambiguous questions are what student reports (Q-003) will surface later.
- Do not mark Y from the model's agreement alone.
