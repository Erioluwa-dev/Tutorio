> **Desktop development has moved to rede.** See [the workspace plan](docs/REDE.md). The web edition is archived under [legacy/web](legacy/web) outside the active workspace. Web setup instructions below are historical.

# Tutorio

Tutorio is an adaptive AI tutor. It takes a student from "I need to learn this" to mastery they have shown, through a diagnostic, teaching, practice, error diagnosis, reteaching, a novel transfer question and spaced review. Code rules decide what the student does next and when a concept is mastered. The model does not. AI writes explanations, notes and questions, and every scored question is checked independently before a student sees it.

The desktop and terminal editions are active. The web edition is archived.

| Mode | For | Where it runs | Who supplies the AI |
|---|---|---|---|
| **Tutorio (web)** | Students, especially university students preparing for exams | Browser (Next.js app, Postgres) | Tutorio's model gateway (OpenRouter, Google Gemini, CleanAPIs) |
| **rede** (desktop) | Developers and power learners | Windows and macOS desktop app (Tauri), local SQLite | Your own coding agent CLI: Claude Code, Codex, OpenCode or Antigravity |
| **Tutorio Shell** (terminal) | Developers learning software engineering | Terminal (Rust, ratatui), local SQLite | Your own coding agent CLI: Claude Code, Codex, OpenCode or Gemini |

A dated record of what was built and why is in [`docs/LOGBOOK.md`](docs/LOGBOOK.md).

## How the tutoring works (all modes)

1. **Diagnose.** A short diagnostic finds what the student already knows. Diagnostic answers only steer the plan; they can never award more than DEVELOPING.
2. **Teach.** The tutor explains the concept from fundamentals, with worked examples and visuals.
3. **Practise.** Questions are picked by rules: practice items, then a retry from an unseen variant group, then a transfer question the student has not met before.
4. **Grade.** Grading is deterministic first: exact answers, computed maths, and code run in a sandbox. Free-text answers are graded per rubric criterion by a model, and the grade is computed in code.
5. **Diagnose errors and reteach.** A wrong answer is matched against a misconception catalogue (with a model fallback), and the student gets targeted reteaching and a hint ladder that is checked so it never leaks the answer.
6. **Track mastery.** DEVELOPING → PROFICIENT (needs a correct transfer answer) → MASTERED (needs an independent correct answer at least 7 days later). Spaced reviews follow at 7, 21 and 60 days. Every mastery change has an audit trail.

**Verified content.** Generated questions pass layered checks before use: structural rules, a recomputed answer (SymPy for maths, a sandbox for Python, C and SQL), and a blind solve (a fresh checker session on desktop, with an optional separate provider). Students can report a question, and suspect questions are flagged for review.

## Archived web edition

The former web product lives in `legacy/web`. A student signs up (email and password), then works semester-first:

- **Semester and courses.** Add your university modules, upload your own materials (lecture notes, course outlines, past questions, assignments), and Tutorio teaches from them. The first target is UNILAG Computer Science, 100 level.
- **Open topics.** Start a course on any programming, maths, physics or chemistry topic. Tutorio plans a concept map and generates a verified question bank. The hand-written **recursion** course is the reference curriculum.
- **Learning sessions** run the loop above, with hints, an "I don't know" option and a pause/resume.
- **Study notes** written by the tutor on request, grounded in the course, with SVG visuals and export.
- **Exam prep:** past-paper practice, assignments and timed mock exams per module.
- **Review:** due spaced reviews open a dedicated review session, with one fresh question per due concept.
- **Dashboard:** mastery per concept, weak areas, next action and resumable sessions.
- **Admin:** answer-key review and teacher review queues for reported or flagged questions.

**Runtime AI.** The web app calls models only through the provider-agnostic **model gateway** (`packages/ai`). Callers ask for a capability tier (`fast`, `standard`, `reasoning`, `verifier`), never a vendor model name. Each tier has an ordered list of providers with failover and a circuit breaker. The `verifier` tier uses CleanAPIs for independent solves. Outputs are schema-validated, and each course has a token and call budget. Anthropic models are not used at runtime at launch.

## rede (desktop)

![rede workspace](docs/rede/workspace.png)

A desktop app in `apps/desktop` (Tauri; UI in `apps/desktop/ui`, Rust backend in `apps/desktop/src-tauri`), currently **0.5.8** in development. Instead of a Tutorio API key, it drives coding agent CLIs you already have and are signed in to.

- **Council.** Choose a **Lead** tutor (Claude Code, Codex, OpenCode or Antigravity `agy`) and use the same subscription or a separate tutor as **Checker**. On macOS 12 Monterey, Claude Code falls back to `claude-legacy` automatically. Each agent runs unattended but is confined to Tutorio's MCP authoring tools; its shell, file and web tools are turned off.
- **Study.** Set a topic, target and exam date, and attach course images (slides, syllabus photos, past-question screenshots). The lead builds a roadmap of up to three study topics with subtopics, then textbook-depth study guides: concept notes up to 2,500 words with a "Go deeper" section, handwritten-style worked examples on squared paper, hand-drawn diagrams, LaTeX formulas and one-click A4 PDF export. Offline pilots for statistics, history and programming need no agent.
- **Assessments** are opt-in. A study guide is saved on its own. A quiz or timed mock starts only after you confirm the question count. Before a scored question is published, a fresh checker session solves it blind. Written assignments accept photos of handwritten working for rubric grading.
- **External reviewers.** Other agents can act as Checker over ACP or the bundled peer client (`node apps/desktop/interop/peer.mjs`).
- **Local first.** Drafts, images, submissions, PDFs and progress stay in a local SQLite workspace.

Releases are built by `.github/workflows/desktop-release.yml` as a Windows installer and an Intel macOS `.dmg`. Full usage, including the ACP reviewer protocol, is in [`apps/desktop/README.md`](apps/desktop/README.md).

## Tutorio Shell (terminal)

A terminal tutor for software engineering in `apps/shell`, a Cargo workspace. Its crates are also used by Dev Mode.

- Pick an agent (Claude Code, Codex, OpenCode, Gemini) or **Demo**, which needs no CLI. Ask for a course, read lessons, and open each exercise in your `$EDITOR`. Submit it to have it run and graded, and see your progress.
- Exercises are verified before saving: the reference solution must pass, the starter code must fail, and the agent must solve it independently. Tests run in an allowlisted runner with a temporary directory, a timeout, a cleared environment and an output cap, plus bubblewrap where it is installed.
- The mastery rules are a Rust port of `packages/core`. Progress is an append-only SQLite event log.
- Agents connect over the Agent Client Protocol (Codex, OpenCode, Gemini) or Claude Code's stream-json. Tutorio exposes its tutor tools on a local MCP server (127.0.0.1, bearer token).

Run it with `cargo run -p tutorio-shell` from `apps/shell`. It needs an interactive terminal. Runs with real agent CLIs are still untested (task X-009).

## Repository layout

| Path | What it is |
|---|---|
| `legacy/web` | Tutorio web app (Next.js) |
| `apps/desktop` | Tutorio Dev Mode desktop app (Tauri UI and backend, ACP peer client) |
| `apps/shell` | Tutorio Shell and shared Rust crates: `contracts`, `engine`, `store`, `verify`, `tools`, `acp`, `claude`, `shell` |
| `packages/core` | Pure rules: mastery, question selection, grading, review schedule |
| `packages/learning` | The learning service and course generation |
| `packages/ai` | The runtime model gateway (tiers, providers, failover) |
| `packages/db` | Drizzle schema, migrations and user-scoped repositories (Postgres) |
| `packages/content` | The recursion curriculum and benchmark requests |
| `docs/` | Planning, decisions, audits and validation records |

## Getting started

### TypeScript packages

The workspace scripts use [Bun](https://bun.sh). Copy `.env.example` to `.env.local` at the repo root, then set the database URL and at least one model key (`GEMINI_API_KEY`, `OPENROUTER_API_KEY` or `CLEANAPIS_API_KEY`). `.env.local` is untracked; never commit it.

```bash
bun install
bun run typecheck
bun run lint
bun run test
```

- `bun run test:pg` runs the database tests against a real Postgres server.
- From `packages/learning`: `bun run bench:generation` runs the generation benchmark against real models. It is slow and paces itself for free-tier rate limits. `bun run bench:score <review.csv>` scores a filled-in key review.

### Dev Mode and Shell

Both need a Rust toolchain. Dev Mode builds with the Tauri 2 CLI from `apps/desktop/src-tauri` (`npx @tauri-apps/cli@2 dev` or `build`), and the Shell with `cargo run -p tutorio-shell` from `apps/shell`. Either one needs at least one supported agent CLI installed and signed in, except for Dev Mode's offline pilots and the Shell's Demo agent.

## Status

Built: the full learning loop, open-topic generation with layered verification, spaced review, study notes, the semester-first redesign with materials and exam prep, Dev Mode, and the Shell. Still waiting on a person: final model ids for each gateway tier, a run of the prompts against real models, human review of answer keys and rubrics, and the MVP quality reviews. See [`docs/PROGRESS.md`](docs/PROGRESS.md) and [`docs/TASK_BOARD.json`](docs/TASK_BOARD.json).

## How Tutorio is developed

The product's runtime AI (above) is separate from the agents that write the code. Development uses Claude Opus 5.5 as the **Architect** (architecture, decisions, final review), Claude Sonnet 5.5 as the **Builder** (feature implementation) and Claude Haiku 5.5 as the **Scout** (research, tests, small tasks). Agents do not edit the same files at the same time unless the work has been explicitly split. The Architect reviews work before it counts as complete. See [`docs/09_AGENT_WORK_PROTOCOL.md`](docs/09_AGENT_WORK_PROTOCOL.md).

Core principle: agents are an internal orchestration mechanism, not "a council of chatbots". The student experiences one adaptive tutor.

## Documents

- [`docs/START_HERE.md`](docs/START_HERE.md): development sequence and first build target
- [`docs/01_PRD.md`](docs/01_PRD.md): product requirements
- [`docs/02_SYSTEM_ARCHITECTURE.md`](docs/02_SYSTEM_ARCHITECTURE.md): architecture and decision records (D-1 onward)
- [`docs/03_AI_ORCHESTRATION.md`](docs/03_AI_ORCHESTRATION.md): agent roles, contracts, runtime model routing
- [`docs/04_DATA_MODEL.md`](docs/04_DATA_MODEL.md): domain model and persistence
- [`docs/05_UX_SPEC.md`](docs/05_UX_SPEC.md): product flows and screens
- [`docs/06_EVALUATION.md`](docs/06_EVALUATION.md): learning-quality and product evaluation
- [`docs/07_SECURITY_PRIVACY.md`](docs/07_SECURITY_PRIVACY.md): security, privacy, abuse and safety
- [`docs/08_EXECUTION_PLAN.md`](docs/08_EXECUTION_PLAN.md): phased delivery plan and tasks
- [`docs/09_AGENT_WORK_PROTOCOL.md`](docs/09_AGENT_WORK_PROTOCOL.md): rules for development agents
- [`docs/10_SCREEN_PLAN.md`](docs/10_SCREEN_PLAN.md): screen plan
- [`docs/11_INPUT_OUTPUT_AND_TOOLS.md`](docs/11_INPUT_OUTPUT_AND_TOOLS.md): input, output and tools
- [`docs/12_MATERIALS_AND_EXAM_PREP.md`](docs/12_MATERIALS_AND_EXAM_PREP.md): study materials, past questions and exam prep
- [`docs/13_FRONTEND_REDESIGN.md`](docs/13_FRONTEND_REDESIGN.md): semester-first frontend redesign
- [`docs/14_PHASE_3G_BUILD_PLAN.md`](docs/14_PHASE_3G_BUILD_PLAN.md): Phase 3g build plan
- [`docs/15_LOCAL_HANDOFF.md`](docs/15_LOCAL_HANDOFF.md): local handoff for Phase 3g and 3h work
- [`docs/MODEL_SELECTION_RUNBOOK.md`](docs/MODEL_SELECTION_RUNBOOK.md): choosing runtime models per tier
- [`docs/HUMAN_REVIEW_SHEETS.md`](docs/HUMAN_REVIEW_SHEETS.md): answer-key review sheets
- [`docs/PROGRESS.md`](docs/PROGRESS.md): what is built and what is left
- [`docs/LOGBOOK.md`](docs/LOGBOOK.md): what was done, in order, and why
- [`docs/TASK_BOARD.json`](docs/TASK_BOARD.json): machine-readable task list (must match `08_EXECUTION_PLAN.md`)
