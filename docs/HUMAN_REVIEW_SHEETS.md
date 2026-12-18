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

## Pre-check 18 December 2026

A machine pre-check to shorten the human review. It reviews nothing: both gates stay **awaiting human review**, and no verdict column in any sheet was filled. "Confirmed right" means the key equals what running or computing the question gives; it says nothing about wording, fairness or level.

### C-001 / Q-004: recursion (61 questions)

| Checked mechanically | Confirmed right | Confirmed wrong | Needs a person |
|---|---|---|---|
| 57 | 57 | 0 | 4 rubrics, plus wording of all 61 |

How: `packages/learning/src/recursion-keys.test.ts` (`bun test src/recursion-keys.test.ts` in `packages/learning`, about 8 s) runs each question's own code in the Pyodide sandbox, independently of the author's verify scripts:
- 40 exact-value keys: stdout, the asked line, a printed variable, a call counter wrapped round the function, or the peak frame depth from `sys.setprofile`; `bc-value-1`/`-2` try 0 to 10 in the blank and only the key prints the target.
- 15 multiple-choice keys: every option substituted into the blank and run (exactly one prints the target), or the run's outcome matched to the options (RecursionError, `None`, first function to return, traceback frame below `log`, call-count ratio constant at about 1.618 for `tree-calls-2`, only `total(n - 1)` terminates for `rc-progress-1`).
- `bc-identify-1`: the only `return` line that does not call `fact`. `rc-trust-1`: SymPy says `5*24` equals `120`, and `math.factorial(5)` is 120.

Rows a person must still look at:
- `rc-transfer-2` rubric: criterion `shorter` requires "one character shorter"; a correct `s[-1] + reverse(s[1:-1]) + s[0]` shortens by two (ran: `reverse('abcde')` gives `edcba`) and would miss it.
- `cs-explain-1` rubric: judge whether "It uses the stack" as no-credit is too strict next to criterion `stack-order`, and the `shared-n` mapping.
- `bc-explain-1` rubric: fairness of the three criteria and the `stops-itself` mapping; no mechanical check possible.
- `tr-explain-1` rubric: premise confirmed (ran: prints `1`, `2`, `3` on separate lines); criteria and `print-on-way-down` mapping need a person.
- `bc-identify-1` wording: "the base case result of `fact`" is awkward; key `b` (`return 1`) is right.
- All 61: wording and clarity (`question_clear`) cannot be checked mechanically.

Proposed corrections: none.

### G-009: the 8 keys the model review marked wrong (of 408)

| Checked mechanically | Confirmed wrong | Rejected (key right) | Needs a person |
|---|---|---|---|
| 0 | 0 | 0 | 8 |

Blocked: `review.model.csv` is an untracked output under the git-ignored `benchmark-results/` and is not on this machine (searched the whole file system), so the flagged rows, their prompts and keys are not available to recompute. What is known comes from `docs/LOGBOOK.md` section 7 only: four arithmetic slips in multi-step algebra, two conceptual (binary search), one SQL fact, one incoherent question. With the file, `bun run review:sheets sample <file>` puts the 8 rows first; the four algebra rows can then be recomputed with the maths checker (SymPy), the two binary-search rows and the SQL row by running code (Pyodide, the SQL sandbox), and the incoherent question needs a person.

Proposed corrections: none (nothing could be recomputed).

### Side finding

The Pyodide sandbox does not flush Python's stdout after each program: output with no final newline (`print(x, end="")`) comes back empty and leaks into the next program in the batch (ran `["print('a', end='')", "print('b')"]`: got `""` and `"ab\n"`). A reviewer running `tree-order-1` through the sandbox would see an empty result; the pre-check test flushes itself. The fix belongs in `packages/learning/src/sandbox.ts`, not in this review.
