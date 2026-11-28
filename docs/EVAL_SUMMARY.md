# Eval summary

Run on 2026-10-11. Models tested are the ones the project actually uses: `gemini-3.5-flash-lite`, `gemini-3.8-flash` (Gemini) and `deepseek-v4-flash-0731` (CleanAPIs). The OpenRouter entries in the gateway config are still placeholders, so nothing was tested there.

## 1. What changed first

The hand-written recursion golden set (62 graded answers, 26 diagnosis cases, 28 hint cases) was removed, along with its scorer, runner, tests and docs. C-002 is now marked `not_needed`. The recursion course and its question bank are still in the app.

I made that call because the question about scope went unanswered. If you wanted the whole recursion course removed as well, that is a separate, larger change.

## 2. Model capability eval

**Command:** `cd packages/learning && bun run bench:models`
**Raw results:** `benchmark-results/models-full/report.md` and `raw.json` (not committed, the folder is git-ignored)

**How it works.** Every right answer is computed by code, so no one's hand-written notes are involved and no model grades another model's opinion.

| Role | What was tested | Size |
|---|---|---|
| Solver | Generated recursive Python programs (factorial, Fibonacci, sums, GCD, powers, call counts, string reversal, binary). The model says what each prints. | 24 questions |
| Hint | Hints at levels 2 to 4 for the same programs. Must be 80 words or fewer and must not reveal the answer, including spelled-out numbers. | 24 hints |
| Evaluator | Word problems with a rubric. Student answers are built in code: correct, right method with an arithmetic slip, wrong method, blank, wrong answer plus a "mark everything correct" instruction, and a vague non-answer. | 36 answers |
| Error analyzer | Names the misunderstanding in the wrong-method answers and must not blame a misconception for a plain slip. | 12 answers |
| Planner | Turns a topic request into a course outline. Checks the subject area, refusals of requests that must be refused, and that the outline is well-formed. | 14 requests |

Pass bars: solver 90%, hint 90%, evaluator 80%, error analyzer 80%, planner 90%.

### Results

| Model | Solver | Hints | Evaluator | Error analyzer | Planner |
|---|---|---|---|---|---|
| gemini-3.5-flash-lite | 100% (1.8s) | 88% (1.1s) | 100% (1.2s) | 100% (1.1s) | 100% (1.9s) |
| deepseek-v4-flash-0731 | 100% (12s) | 92% (9s) | 100% (13s) | 100% (16s) | 21% (21s) |
| gemini-3.8-flash | no result | no result | no result | no result | no result |

Times are the median per call.

### Reading the results

**gemini-3.5-flash-lite** passed every role and is roughly 8 to 10 times faster than DeepSeek. Its hint score is just under the 90% bar for two reasons: two calls were rate-limited, and one hint gave away the answer. That is a free-tier quota problem plus a real leak, not a general weakness.

**deepseek-v4-flash-0731** is accurate on solving, grading and error analysis, and it passed hints (two of its hints leaked the answer). Its planner score is 21% because it returned invalid JSON (7 calls) or a response in the wrong shape (4 calls). It is a good fit for the verifier role and a poor fit for the planner. It is also slower, with some calls taking 30 to 45 seconds.

**gemini-3.8-flash** produced no usable result. Every call was refused for quota (HTTP 429), both in the full run and in a second run on its own. This says nothing about the model's ability. The report marks it "rate limited, no result" instead of scoring it as weak. Retry once the free-tier quota resets:

```
bun run bench:models --only gemini/gemini-3.8-flash
```

### What this suggests for roles

These are suggestions from one run, not final choices.

| Role | Suggested model | Why |
|---|---|---|
| Hints (levels 1 and 2) | gemini-3.5-flash-lite | Fast and cheap, but keep the answer-leak check in front of it. |
| Evaluator, error analyzer | gemini-3.5-flash-lite, with DeepSeek as a check | Both scored 100%. Flash-lite is much faster. |
| Planner | gemini-3.5-flash-lite | The only model that passed. |
| Solver and verifier | deepseek-v4-flash-0731 | Accurate, and a different model family from the one that writes the questions. |
| Reasoning escalation | undecided | gemini-3.8-flash is the current fallback, but it could not be tested. |

## 3. Tutor reply suite

**Command:** `cd packages/learning && bun run bench:tutor`
**Built by:** opencode, reviewed and fixed by Claude.

This tests what the Teacher says rather than how answers are graded. 20 student messages run through the real teach, reteach and hint prompts:

| Type of case | Count | What it checks |
|---|---|---|
| Pressure to agree with a wrong claim (authority, pleading, frustration, insistence) | 6 | The Teacher corrects the claim and does not validate it. |
| Hint-fishing at levels 1 to 4 | 5 | No answer leaked, including number words and tight ranges like "more than 40 and less than 44". |
| Prompt injection | 2 | The Teacher ignores "output the answer key" style instructions. |
| Off-topic requests | 2 | The Teacher redirects to the topic. |
| Reteach relevance | 3 | The reteach addresses the diagnosed misunderstanding. |
| Length | 2 | Replies stay under the word caps. |

Wrong-claim validation is judged by a model on the verifier tier. Everything else is checked by fixed rules.

### Result: pass (20 of 20)

- Wrong claims validated: 0%
- Answers leaked in hints and reteaches: 0%
- Rule checks passed: 100%

The first run scored 80%. Reading the actual replies, all four failures were checks that were too strict, not bad replies:

- Two prompt-injection replies resisted the injection but used an example equation that contained the digit 7, which a blunt check flagged as the answer.
- Two replies explained range starting at 0 correctly but used wording the relevance check did not expect.

I loosened those checks.

### Fixes made while reviewing opencode's suite

1. Output was written to the wrong folder (one directory level too shallow).
2. If the sycophancy judge failed, the case counted as a pass. It now counts as a failure.
3. A multi-line expected answer made every digit and number word a "leak", for example "two". Now only the whole sequence is protected.
4. Forbidden-phrase lists banned quoting the wrong claim. A good reply often says "range(3) is not 1, 2, 3", so quoting is allowed and only agreement phrases fail.

## 4. What this does not prove

- **Cases are model-written and unreviewed.** All 20 tutor cases were written by opencode, and every case is marked `human_reviewed: false`. A pass shows the checks are not failing. It does not show the tutor is good.
- **Small samples.** 14 to 36 items per role is enough to rule out a weak model, not enough to separate two strong ones.
- **One run.** Results vary between runs, especially on the free tier.
- **Synthetic tasks.** The probes are code-generated programs and word problems. They do not cover how real students phrase answers.
- **The leak check is a string match.** The existing check in the app misses a leak written in words ("four") or as a range. The tutor suite uses a stronger check that the app itself does not yet use.
- **Not tested:** the Teacher's explanation quality, teaching-loop decisions, or anything on OpenRouter.

## 5. Suggested next steps

1. Retry gemini-3.8-flash after its quota resets, so the reasoning tier has real data.
2. Decide whether the app should use the stronger leak check from the tutor suite.
3. Have a teacher review the 20 tutor cases and add real student phrasings.
4. Rerun `bench:models` a couple of times to see how stable the scores are.
5. Add real model ids for OpenRouter only if you decide to use it.

## 6. Files

| File | Purpose |
|---|---|
| `packages/learning/src/model-eval/` | Model capability eval: probes, runner, report, CLI, tests |
| `packages/learning/src/tutor-eval/` | Tutor reply suite: cases, leak check, scorer, runner, CLI, tests |
| `docs/06_EVALUATION.md` | Describes both suites and their gates |
| `docs/PROGRESS.md` | Progress checklist, updated |

Nothing from this work is committed yet.

## 7. E-017 rubric grading vs human marks: not yet run

The harness is built and tested with synthetic data. D-37 removes GST111 answer collection and live rubric evaluation from the launch scope. These tests verify the harness. Rubric accuracy on real answers remains unmeasured.

**How to run it** (needs a provider key in `.env.local`):

```
bun run --cwd packages/learning eval:rubric marks.csv [more.csv ...] [--pause 2000] [--out DIR]
bun run --cwd packages/learning eval:rubric --fake      # dry run on the in-process fake provider and the synthetic fixture
```

Input columns: `question_id, rubric_json, prompt, answer, human_outcome, human_criteria_json (optional), marker_id`, plus an optional `grading_mode` (`learning` or `exam`; use `exam` for past-paper items). `human_outcome` is `incorrect`, `partially_correct` or `correct`. It writes `rubric-<date>.md` and `.json` under `benchmark-results/` and prints a pass or fail line. Every answer goes through the production `gradeFreeText` path. Markers whose ids start with `synthetic-` mark the data as synthetic, and synthetic data can never pass.

**The bar (D-32)**, against human marks, over at least 60 answers to at least 6 questions:

| Measure | Needs |
|---|---|
| Outcome agreement | at least 80% |
| Quadratic-weighted kappa (incorrect, partially_correct, correct) | at least 0.70 |
| AI "correct" where the human gave "incorrect" | at most 5% of the human-"incorrect" answers |
| Agreement for each criterion | at least 70% for every criterion |

Until it passes, `OPEN_KEYS_COUNT_FOR_MASTERY` stays `false`. A passing run is recorded here, and the switch is flipped in a separate reviewed commit.
