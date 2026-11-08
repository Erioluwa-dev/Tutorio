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
