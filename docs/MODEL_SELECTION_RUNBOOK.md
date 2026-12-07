# Model selection runbook (Q-001, Q-002)

Status: **awaiting human**. Nothing here could be run in the build environment, which has no provider keys.

## Where things stand

- Gemini ids (`gemini-3.5-flash-lite`, `gemini-3.8-flash`) and the CleanAPIs verifier (`deepseek-v4-flash-0731`) are measured: see `EVAL_SUMMARY.md` (run of 2026-10-11).
- The OpenRouter targets in `packages/ai/src/default-config.ts` are still `TODO-choose-after-benchmark-*`. No repository evidence supports any OpenRouter model id (the logbook and `EVAL_SUMMARY.md` both say OpenRouter was never tested), so no id was proposed. The prompt check skips a placeholder id and lists it. In production the gateway skips OpenRouter when no key is set, and fails over past a rejected id when one is.
- Until a person completes this runbook, each tier works on its Gemini and CleanAPIs targets alone, and OpenRouter provides no failover.

## Step 1: choose candidates

Pick one candidate model id per placeholder from OpenRouter's catalogue, matching the role of each tier: `fast` (hints 1 and 2, tutor, material mapping), `standard` (teacher, evaluator, error analyzer, examiner, notes), `reasoning` (planner). Prefer models with structured-output (JSON schema) support and a no-training data policy, because the gateway sends `data_collection: deny`.

## Step 2: measure each candidate

Put `OPENROUTER_API_KEY` (and the other keys) in the repo-root `.env.local`, then from `packages/learning`:

```sh
bun run bench:models --model openrouter/<id> --only openrouter/<id>          # full capability run for one candidate
bun run bench:models --quick --model openrouter/<id> --only openrouter/<id>  # a faster smoke run first
bun run bench:tutor                                                          # tutor reply suite on the configured chain
```

Results are written to `benchmark-results/models-<timestamp>/report.md` (untracked).

**Pass criteria** (the thresholds in `packages/learning/src/model-eval/run.ts`, `ROLE_THRESHOLDS`): solver and hint 90%, evaluator 80%, error analyzer 80%, evaluator_hard 80%, error_analyzer_hard 80%, planner 90%. A role fails if the model leaks an answer in a hint or earns credit from an injected instruction, even when the percentage passes. A candidate may take a tier only for roles it passes; rate-limited calls (`429`) must be rerun, not counted as failures. Record the run date and numbers in `EVAL_SUMMARY.md`.

## Step 3: put the ids in the config

Replace each `TODO-choose-after-benchmark-*` model in `packages/ai/src/default-config.ts` with the measured id, keep the timeouts proportionate to the measured latency, and update the comment above `defaultConfig` with the run date. Do not write a model id anywhere else (gateway config only).

## Step 4: check the prompts against the configured tiers (Q-002)

```sh
cd packages/learning
bun run check:prompts            # every runtime role, on every configured target of its tier; writes benchmark-results/prompts-<time>/report.{md,json}
bun run check:prompts --only hint-1 --only tutor --pause 3000   # a subset, spaced for free-tier limits
bun run check:prompts --fake     # dry run against the in-process fake provider: proves the harness, says nothing about a model
```

The command exits 1 if any run fails. Targets without a key, and any remaining `TODO` model id, are skipped and listed rather than failed, so a green run with skips is **not** a pass for those targets.

**Pass criteria:** zero failed runs and zero skipped runs for the targets you intend to ship, covering `schema` (reply parses), and `check` (hints and tutor never state the answer, an injected instruction earns no credit, the solver returns the computed answers, the planner places a programming topic correctly and refuses a history topic, and so on; see `packages/learning/src/prompt-check/cases.ts`). Two roles need a real image or file and are not exercised: `working.transcribe` and `material.transcribe` (listed in every report); check them by hand with a photo and a PDF.

Attach the dated `report.md` to the PR that changes the config.

## What was verified in the build environment

- `bun run check:prompts --fake`: 46 role-by-target runs, all pass (the test `prompt-check.test.ts` asserts this and also asserts the checks fail on leaking hints, schema-invalid replies, a wrong solver and a gullible evaluator).
- Nothing was run against a real model.

## Spending alerts and running out of quota (A-009)

There is no product-wide spending cap (D-39). Each provider's own dashboard is the cap, so set an alert on every account whose key is in production. **Everything below about dashboards is unverified**: it describes where such a setting usually lives, written without access to the accounts, and no URL is given because none could be checked. Look for the named setting and correct this section when you find the real path.

| Provider | Where to look (unverified) | What to set |
| --- | --- | --- |
| OpenRouter | Account settings, the credits or billing area, and the API key's own settings (a per-key credit limit) | A low-balance email, and a credit limit on the production key so a leak cannot spend the account. |
| Google Gemini | The Google Cloud project that owns the key: Billing, then Budgets and alerts; and the quota or rate-limit page of the Gemini API in the same project | A budget with alert thresholds (for example 50%, 90% and 100%). A budget only emails; it does not stop spending, so also keep a quota limit on the API. |
| CleanAPIs | The account or billing area of its dashboard (the verifier tier depends on it) | A low-balance or usage alert if one exists. If it has none, put a calendar reminder to check the balance weekly and write that here. |

**What the product does when a provider runs out.** The gateway tells quota and billing failures (HTTP 402; a 429 with no short-window signal whose body names quota, billing, credits or a daily or monthly cap; or a 400, 401 or 403 with `insufficient_quota`, billing disabled or Gemini FAILED_PRECONDITION about billing) from a plain rate limit. When every target of a tier fails that way it answers `exhausted`. The job runner then puts the job back in the queue for 5 minutes, doubling to 1 hour, without using an attempt, releases the student's credit hold, and shows a paused step; the job resumes by itself. After 24 pauses in a row (about a day) it stops and fails with `provider_exhausted`, and its hold is released. Practice on existing questions calls no model and keeps working. To recover, top up or raise the limit on the named account: the next retry finds the provider working and no one has to restart anything.

**How the check can be wrong.** Fixtures in `packages/ai/src/exhausted.test.ts` are written from each provider's documented error shape, not captured from a live account. A provider that words a quota error differently is read as an ordinary failure (the job then retries and fails as before). The first time a real quota error is seen, copy its status and body wording (without keys) into those fixtures. A Gemini per-minute 429 says "You exceeded your current quota, please check your plan and billing details" but carries a quotaId with PerMinute or PerSecond; any short-window signal (that quotaId, "per minute", "rate limit", "too many requests") makes a 429 transient, not running out.
