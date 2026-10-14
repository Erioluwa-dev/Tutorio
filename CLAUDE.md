# Tutorio

Adaptive AI learning system. Planning docs are in `docs/`; start with `README.md` and `docs/START_HERE.md`.

## Runtime AI is separate

The product itself does not call Anthropic models at launch. It uses a provider-agnostic gateway with `fast` / `standard` / `reasoning` tiers; the providers are OpenRouter and Google Gemini with ordered failover per tier (not round robin; see D-7 in `docs/02_SYSTEM_ARCHITECTURE.md`). Stack: Drizzle + Postgres, Better Auth (email + password). Never hardcode a vendor model name outside the gateway config.

## Keep in sync

`docs/TASK_BOARD.json` must match the task IDs in `docs/08_EXECUTION_PLAN.md`; update both in the same commit.
