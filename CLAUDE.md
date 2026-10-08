# Tutorio

Adaptive AI learning system. Planning docs are in `docs/`; start with `README.md` and `docs/START_HERE.md`.

## Development roles

| Role | Model | Owns |
|---|---|---|
| Architect | Claude Opus 5.5 (`claude-opus-5-5`) | architecture, ambiguous decisions, domain contracts, hard debugging, final review |
| Builder | Claude Sonnet 5.5 (`claude-sonnet-5-5`) | production feature implementation and integration |
| Scout | Claude Haiku 5.5 (`claude-haiku-5-5`) | repo research, tests, fixtures, migrations, small isolated fixes |

Rules are in `docs/09_AGENT_WORK_PROTOCOL.md`. When spawning subagents for this project, use the model that matches the task's role.

The main session acts as Architect and saves tokens by delegating: hand large tasks to the Builder or Scout with a tight, self-contained brief, and do only small tasks directly. Review every delegated result before pushing.

## Runtime AI is separate

The product itself does not call Anthropic models at launch. It uses a provider-agnostic gateway with `fast` / `standard` / `reasoning` tiers; the providers are OpenRouter and Google Gemini with ordered failover per tier (not round robin; see D-7 in `docs/02_SYSTEM_ARCHITECTURE.md`). Stack: Drizzle + Postgres, Better Auth (email + password). Never hardcode a vendor model name outside the gateway config.

## Keep in sync

`docs/TASK_BOARD.json` must match the task IDs in `docs/08_EXECUTION_PLAN.md`; update both in the same commit.
