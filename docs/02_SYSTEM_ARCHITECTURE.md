# 02 — System Architecture

## Architecture goal
Keep the MVP simple enough to ship while preserving clean boundaries for later multi-model orchestration.

## Recommended initial stack
- Web: Next.js + TypeScript
- UI: React
- API/application layer: TypeScript
- Database: PostgreSQL
- ORM/query layer: Drizzle ORM (tests on PGlite; production Postgres host decided at deploy time)
- Authentication: Better Auth with the Drizzle adapter; email + password for MVP (Google sign-in later)
- AI gateway: provider-agnostic abstraction with tier-based routing; providers OpenRouter and Google Gemini (others addable) via their OpenAI-compatible APIs; Anthropic models not used at launch
- Observability: structured logs + request/agent traces
- Tests: unit + integration + end-to-end
- Deployment: production platform appropriate to the chosen stack

Do not lock vendor-specific infrastructure until the Architect reviews the repository and constraints.

---

## MVP architecture decisions

These resolve open questions in the original pack. Changing any of them requires an Architect decision.

### D-1 Curriculum source: hand-authored seed (extended by D-8)
The concept list, prerequisite links, question bank, rubrics, hints for levels 1–3, and misconception catalog for **recursion** are authored by hand and stored as versioned seed data in the repository, loaded into the database.

Reason: the diagnostic needs a trustworthy prerequisite map on day one, and the PRD forbids ungrounded curriculum generation. LLM-generated curricula are post-MVP.

### D-2 Questions come from the authored bank (extended by D-8)
Diagnostic, practice, retry, and transfer questions are selected from the bank, never generated at runtime in the MVP. Each question is tagged with concept, difficulty, and a variant group so retry and transfer items are guaranteed to be different from ones already seen.

Reason: a generated question with a wrong answer key produces false mastery updates.

### D-3 No execution of student code
The MVP does not run student code. Programming questions use answer types that can be graded without execution: multiple choice, predict-the-output, fill-in-the-blank with an exact expected value, and short free-text explanations.

Generated questions are different (G-010): a generated predict-the-output question carries its Python program, which is run before any student sees it, and kept only if the program prints exactly the key. The program runs in Pyodide (CPython in WebAssembly) inside a child Node process under the permission model (read access to the Pyodide package only, no writes, no child processes), with an empty environment, no bridge modules to JavaScript, a timeout and an output cap. Where Node or Pyodide is unavailable, these questions fall back to the independent solve. Running student-submitted code stays post-MVP.

### D-8 Any topic: generated, verified, reused courses
A student can ask to learn any topic. If no course exists for that request, Tutorio generates one and stores it as an ordinary curriculum (`status: generated`), so the whole learning loop (diagnostic, teaching, practice, mastery) runs on it unchanged.

Pipeline:
1. **Intake.** Topic (free text, treated as untrusted data), goal and level.
2. **Plan** (`planner`, reasoning tier). Classify the domain and draft a concept map: 2–6 concepts ending in the target, each with a description, prerequisites and common misconceptions. Domains outside the enabled list (`programming`, `math` at first) are refused with a clear message.
3. **Generate** (`examiner`, standard tier, one call per concept, in parallel). Multiple-choice and exact-value questions with keys, at least one transfer item, optional explain-it questions with a structured rubric, and three hints each.
4. **Verify** in code and by an independent solve, before any student sees a question:
   - structure: options unique, key among them, exact answers a single token (numbers for maths), rubrics valid, hints never contain the key
   - independent solve (`solver`): a separate call answers every keyed question without seeing the keys; a question whose key disagrees with the solver is discarded
   - a concept that ends up without enough verified questions is regenerated once; if it still fails, generation fails with a clear message rather than serving a thin course
5. **Top up.** When a student runs out of unseen questions for a generated concept, one more examiner round runs with the same checks, avoiding the concept's existing prompts. Added questions join the shared course. A concept is capped at 40 questions, and the session's LLM budget applies.
6. **Store and reuse.** The course is keyed by the planner's canonical topic, goal and level. Later students with the same request reuse it with no LLM calls. Creation is race-safe: if two requests generate the same course, the first stored wins.

Reason: a fixed bank cannot cover arbitrary topics. A wrong key is the main risk, so keys are checked independently and mastery still requires practice plus a transfer item. Programming output questions are verified by running their program in a sandbox (G-010, see D-3); other keys rely on the independent solve.

### D-9 Tutorio Shell: a personal SWE tutor driven by the learner's own agent CLI
`apps/shell` is a Rust terminal app (ratatui) for one learner, the developer, studying software engineering. It is separate from the web product and does not use the model gateway: the "model" is the learner's own local agent CLI (Claude Code over stream-json; Codex, OpenCode or Gemini over ACP, client written from scratch), signed in with the learner's own login. This is the one place outside the gateway config where an agent is named, and it is for personal use only: no shared or pooled sign-ins.

- **Agent writes, code decides** (as D-5). The agent writes course outlines, lessons, exercises and exams, and judges rubric criteria. The engine computes grades from verdicts, owns mastery (the same states as `packages/core`) and picks the next action. The agent is told the next action; it does not choose it.
- **The agent gets tutor tools only**: an MCP server on 127.0.0.1 with a bearer token. No shell, file or web tools of its own, and no write access to the learner's solution files.
- **Generated content is verified before the learner sees it** (as D-8). A code task carries starter files, a reference solution and hidden tests: the reference must pass, the starter must fail, and a different agent must solve it without seeing the reference and pass. Written tasks carry a rubric that a different agent reviews. Anything that fails is rejected and regenerated.
- **Code runs only through a fixed allowlist of test runners** (Python, TypeScript, JavaScript, Rust, Go; standard libraries only), in a temporary directory with a timeout, a cleared environment and an output cap, under bubblewrap where it is installed.
- **State is local**: SQLite with an append-only event log; derived state is rebuilt from the log. No dependency on the web app or Postgres.

Reason: the learner already pays for an agent CLI, and a strong coding agent can read real code and run real tests, which makes mastery evidence concrete. The risks are the agent doing the learner's work (prevented by the tool set) and wrong generated tests (prevented by verification).

### D-4 Grading is deterministic first
Answers with an exact expected value are graded in code. The LLM evaluator is used only for free-text reasoning: it judges each criterion of the question's rubric, and code computes the grade from those verdicts (see Rubric in `04_DATA_MODEL.md`). Low-confidence LLM grades are recorded as `insufficient_evidence` and do not move mastery.

### D-5 Mastery and next action are code, not LLM calls
The Judge (mastery update) and the orchestrator's next-action policy are deterministic functions over recorded evidence (rules in `04_DATA_MODEL.md`). LLMs produce evidence (grades, diagnoses); they do not set mastery.

### D-6 Runtime models are addressed by tier
Application code requests a tier (`fast`, `standard`, `reasoning`) and a role, never a vendor model name. A config file maps each tier to an ordered failover list of provider + model targets. See `03_AI_ORCHESTRATION.md`.

### D-7 Provider failover, not round robin
Each tier tries its targets in order. A target that fails repeatedly (errors, timeouts, invalid output) is marked down for a cool-off period and skipped. A tier may opt into `rotate`, which spreads load across healthy targets of the same tier while keeping failover.

Reason: round robin across different models makes grading inconsistent for the same student. Every target in a tier must pass the evaluator benchmark (`06_EVALUATION.md`) before it is added, so failover never lowers grading quality.

---

## High-level architecture

```text
Browser
  |
  v
Web App
  |
  v
Application/API
  |
  +----------------------+
  |                      |
  v                      v
Learning Orchestrator   Knowledge Store
(deterministic policy)  (curriculum, attempts,
  |                      mastery, evidence)
  |
  +-----------+-----------+-----------+
  |           |           |           |
  v           v           v           v
Diagnostic  Teacher    Evaluator   Error Analyzer
(rules)     (LLM)      (rules +    (LLM)
                        LLM)
  |           |           |           |
  +-----------+-----------+-----------+
              |
              v
         Model Gateway
     (tiers: fast / standard / reasoning)
              |
              v
      Provider adapter(s)
     (chosen in O-005, swappable)
```

## Core boundaries

### 1. Product API
Responsible for:
- authentication
- courses/topics
- sessions
- answers
- progress

It should not contain prompts or model-specific logic.

### 2. Orchestrator
Responsible for:
- selecting the next learning action
- selecting agent role
- selecting model tier
- assembling context
- applying budget/latency limits
- recording decisions

### 3. Agent layer
Each agent:
- receives a strict input schema
- returns a strict output schema (see `03_AI_ORCHESTRATION.md`)
- has one responsibility
- does not directly mutate student state; the orchestrator persists validated output

### 4. Knowledge state
Central source of truth for:
- concepts and prerequisites
- mastery
- misconceptions
- evidence
- review schedule (post-MVP)

### 5. Model gateway
Provides:
- provider abstraction
- tier-to-model routing via config
- retries
- timeouts
- structured output validation
- token/cost telemetry

---

## Session state machine

```text
CREATED
  -> DIAGNOSTIC          (3–8 bank questions, deterministic grading)
  -> TEACHING            (Teacher explains the selected concept)
  -> PRACTICE            (student attempts a bank question; may request hints)
  -> FEEDBACK            (evaluation result shown)
       if outcome != correct:
         -> RETEACH      (Error Analyzer + targeted Teacher intervention)
         -> PRACTICE     (retry with a different variant)
       if 2 consecutive incorrect on the same concept:
         -> PREREQUISITE_CHECK  (instead of RETEACH)
         -> TEACHING
       if outcome == correct:
         -> TRANSFER     (novel question from a different variant group)
         -> FEEDBACK
  -> MASTERY_UPDATE      (after each graded attempt)
  -> NEXT_ACTION         (orchestrator recommends what to do next)
  -> COMPLETED | PAUSED
```

Rules:
- Every transition is persisted, so a closed browser resumes in the same state.
- MASTERY_UPDATE runs after every graded attempt, not only at the end.
- Repeated failure (2 incorrect attempts on the same concept) routes to a prerequisite check before reteaching.

---

## Agent contract

Every agent call follows the contract defined in `03_AI_ORCHESTRATION.md`:

```text
AgentInput
  student_state
  task
  evidence
  constraints
  output_schema

AgentOutput
  result
  evidence
  confidence
  identified_uncertainties
  recommended_next_action
```

Agents never return arbitrary prose when the orchestrator needs structured data. Student-facing text (an explanation, a hint) is a field inside `result`.

---

## Reliability

Required:
- idempotent session updates
- retry-safe model calls
- structured validation
- timeouts
- fallback tier/provider policy
- partial failure handling
- trace IDs
- cost telemetry

Never allow a failed or invalid model call to create a mastery update. A failed call leaves the session in its previous state and is recorded on the AgentRun.

---

## Runtime cost routing

Default principle:
- `fast` tier: classification, extraction, short hints.
- `standard` tier: teaching explanations, rubric-based grading, error analysis.
- `reasoning` tier: escalation only — low-confidence grades, repeated failures, ambiguous diagnoses.

Use these as defaults and benchmark them (see `06_EVALUATION.md`); the cheapest tier that meets the evaluation bar wins.

---

## Security boundaries

Student content is untrusted input.
Model output is untrusted output.
Never let model-generated content directly execute privileged operations.

Separate:
- application permissions
- tool permissions
- model permissions
- student data access
