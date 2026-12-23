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

Generated questions are different (G-010): a generated predict-the-output question carries its Python program, which is run before any student sees it, and kept only if the program prints exactly the key. The program runs in Pyodide (CPython in WebAssembly) inside a child Node process under the permission model (read access to the Pyodide package only, no writes, no child processes), with an empty environment, no bridge modules to JavaScript, a timeout and an output cap. Where Node or Pyodide is unavailable, these questions fall back to the independent solve. Student code (T-003) runs in the same sandbox. C (E-018, for UNILAG CSC103) runs the same way behind the same executor interface: clang compiled to WebAssembly in its own child process, with the same layers and fallbacks (see "C sandbox" in `11_INPUT_OUTPUT_AND_TOOLS.md`).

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

### D-9 University modules grounded in the student's materials
A module (institution + code, e.g. MTH101) contains a student's uploads, a concept map built from its syllabus and notes, a private question bank, an exam blueprint and assignments. The D-8 planner runs on uploaded text, which is fenced as untrusted data. Generated questions still pass D-8 verification. Domains stay gated by the generation benchmark. See `12_MATERIALS_AND_EXAM_PREP.md`.

### D-10 Past questions carry an answer status; only verified questions move mastery
Extracted past questions start private and `unkeyed`, and move through `proposed` to `verified` (or `disputed`) as evidence arrives: mark scheme, tool, two independent solves on different gateway targets, an AI reviewer, or a human reviewer. The AI reviewer never verifies alone. Open questions are keyed by marking points, and only a mark scheme or a human can verify those. Code decides key status. When a key changes, past attempts are re-graded and mastery is recomputed from evidence by appending events, never editing them. Sharing a question with other students requires the uploader's opt-in.

Reason: students' past papers rarely come with keys, and a wrong key produces false mastery (D-2). Storing questions now and verifying later keeps the material without trusting unverified keys.

### D-11 Assignment modes: Guided (default) and Help
Guided explains, gives hints and checks the student's own working. Help gives a full worked solution, and the attempt is recorded as assisted, so it does not raise mastery. The mode is a per-assignment toggle that is remembered. The data leaves room for a teacher lock.

---

### D-12 to D-33 Phase 3g build decisions
Recorded with their reasons in `14_PHASE_3G_BUILD_PLAN.md`, section 2 (schema files, module concept maps, past-paper items as questions, key-status rules, re-grading, attempts outside sessions, the job queue, sharing merges, priority and mock formulas, teacher scope, the E-017 pass bar, budgets).

---

### D-34 E-006 clarifications
- Legacy means a question whose source is authored or generated; it stays legacy after a human decision. Legacy questions count with a null key class, so the open-key gate does not apply to them.
- `verification_tier` applies only when key status is null. Past-paper and assignment items are governed by key status alone.
- A provider that is unknown never counts as "different" for the two-provider rule.
- A null key in a resolution keeps the stored key; nothing grades against a disputed or unkeyed key.
- AI marking points are capped at 6 (the rubric's `must_include` limit); marks per point stay in the evidence row (E-007).

---

### D-35 E-005 and E-007 decisions
- Past-paper model calls record runs without their output, so nothing about a student's file outlives its deletion (D-21).
- A duplicate merged at confirm becomes a hidden alias of the earlier item and counts as a holder; confirming requires every item to have a topic.
- A code item's program is the last fenced block of its prompt.
- Marking points are capped at 6 for AI drafts and for mark schemes; a mark scheme's `partial_min` is `max(1, ceil(n/2))`.
- A closed item with a mark scheme gets one independent solve; key resolution runs at most 3 times per item per 24 hours.
- E-016: factual concepts with fact cards use grounded practice questions plus an examiner-and-solver transfer item; `GENERATION_EXTRA_DOMAINS` is ignored when `NODE_ENV=production` (so it does not work on a staging deployment built with `next build`); programs importing `mpmath` or `sympy` run with the maths stack loaded.

### D-36 Exam dates belong to each student's course schedule
- Timetable extraction proposes dates for matching enrolled modules at the same institution. The student chooses among multiple proposals for one module and confirms or edits the selected date.
- Each student has one active exam date per module. They can replace it when the schedule changes.
- A later timetable upload may suggest an update, but never replaces an already confirmed date without the student's confirmation. Manual date entry remains available.
- When a confirmed exam entry has no time, use 09:00 Africa/Lagos.

### D-37 Written-answer feedback remains practice only at launch

The launch scope excludes GST111 answer collection and live rubric evaluation. E-017 delivers the evaluation harness for future use. `OPEN_KEYS_COUNT_FOR_MASTERY` stays `false`, so written answers assessed against open keys can receive feedback as practice. Any future decision to count open keys toward mastery still requires D-32 evidence and a reviewed change.

### D-38 Tutorio Shell: a personal SWE tutor driven by the learner's own agent CLI
`apps/shell` is a Rust terminal app (ratatui) for one learner, the developer, studying software engineering. It is separate from the web product and does not use the model gateway: the "model" is the learner's own local agent CLI (Claude Code over stream-json; Codex, OpenCode or Gemini over ACP, client written from scratch), signed in with the learner's own login. This is the one place outside the gateway config where an agent is named, and it is for personal use only: no shared or pooled sign-ins.

- **Agent writes, code decides** (as D-5). The agent writes course outlines, lessons, exercises and exams, and judges rubric criteria. The engine computes grades from verdicts, owns mastery (the same states as `packages/core`) and picks the next action. The agent is told the next action; it does not choose it.
- **The agent gets tutor tools only**: an MCP server on 127.0.0.1 with a bearer token. No shell, file or web tools of its own, and no write access to the learner's solution files.
- **Generated content is verified before the learner sees it** (as D-8). A code task carries starter files, a reference solution and hidden tests: the reference must pass, the starter must fail, and a different agent must solve it without seeing the reference and pass. Written tasks carry a rubric that a different agent reviews. Anything that fails is rejected and regenerated.
- **Code runs only through a fixed allowlist of test runners** (Python, TypeScript, JavaScript, Rust, Go; standard libraries only), in a temporary directory with a timeout, a cleared environment and an output cap, under bubblewrap where it is installed.
- **State is local**: SQLite with an append-only event log; derived state is rebuilt from the log. No dependency on the web app or Postgres.

Reason: the learner already pays for an agent CLI, and a strong coding agent can read real code and run real tests, which makes mastery evidence concrete. The risks are the agent doing the learner's work (prevented by the tool set) and wrong generated tests (prevented by verification).

### D-39 Agentic interface: live tool calls, thinking levels, complexity routing and credits
The web app and Dev Mode show agent work live, take pasted outlines and pictures, and let the learner choose how hard the agents think. Tasks are A-001 to A-016 in `08_EXECUTION_PLAN.md` (Phase 8). The reference design is the "Tutorio agentic interface" canvas: real Agent Elements components (`@21st-sdk/react`, MIT) in Tutorio's tokens, with event-flow diagrams and wireframes.

- **Two audiences, one event stream.** Every model or tool step emits a run event: stage, state, counts and timing. Dev Mode shows the full trace (tool names, arguments, nested checker calls). Web students see the same events as plain-language steps ("Recomputed every maths answer · 9 of 9"), never model names, tiers or arguments, as `10_SCREEN_PLAN.md` requires. The raw web trace is admin-only. Web events carry counts, never content, as D-19 already requires of `job.result`.
- **Paste instead of upload.** A pasted outline (rich text and plain text) or picture enters the same materials path as an upload. The server still checks the real file type, caps the size and strips photo metadata. Turning an outline into course structure is a visible step.
- **Thinking level: Low, Auto, High.** The task's complexity picks the tier, and the thinking level picks the model inside that tier. The planner labels each task `light`, `normal` or `hard`; code maps the label to a tier (D-5, D-6): `light` → `fast`, `normal` → `standard`, `hard` → `reasoning`. The planner and the notes editor start on `reasoning` whatever their label. Inside a tier, Low takes the most cost-effective target, High the most capable one, and Auto the balanced default order. Every target still passes the D-7 benchmark first. Model names live only in the gateway config.
- **Checking is never downgraded.** The `verifier` tier and grading ignore the thinking level. The verifier stays on a different model family from the question writer on every level, and the config is rejected at load if it does not.
- **Sub-agents write notes.** A planner fixes the outline, headings, terms and notation; up to three section writers run in parallel, each with its outline slice and its materials; one editor pass merges them and runs the existing note checks. All writers share the job's budget.
- **Hard caps on every reply.** Every gateway target has a `maxOutputTokens`, and every role has its own ceiling. Each call asks for the smallest of the role ceiling, the target limit and what is left of the job's budget, so the last call cannot overshoot. Inputs are trimmed to a set size before they are sent.
- **Student credits.** Work costs credits: tokens weighted by tier (`fast` 1×, `standard` 4×, `reasoning` 12× until real prices are set), so harder tasks cost more. A student has 600 credits per rolling 5 hours, 1,500 per rolling 24 hours and 7,500 per rolling 7 days, and a job starts only if all three windows have room. A job holds its estimated credits when it starts, then is charged what it used and the rest is released. Credits are a ledger of timestamped entries, not a counter that resets. Checking is part of the job's price.
- **No global spending cap.** When every provider for a tier is out of quota or money, the job queue pauses instead of spending retries, jobs wait to resume, and students see that new questions cannot be made right now. Practice on existing questions keeps working because it calls no model. Each provider's own dashboard carries a spending alert.
- **Dev Mode uses no credits.** It runs on the learner's own agent CLI and account (D-38 for Shell, the council for Dev Mode). The thinking level maps to each CLI's own model and effort settings. Runs have a maximum number of turns, a time limit and a cap on each tool output's size, to stop a stuck agent, not to save money.

Reason: learners trust what they can watch, and the live trace makes the verification visible. Letting a model choose vendor models directly would make grading inconsistent between students, make costs unpredictable and skip the benchmark, so the model labels complexity and code decides. Per-reply ceilings and rolling credit windows bound one student's spend without a product-wide cap.

### D-40 A student's extra topics are a private overlay on the shared module map
Class drops (Phase 9, CD-001 to CD-009) let a student add pictures and pasted notes from one class to a module. When a drop covers material the shared concept map does not, accepting an "extra topic" creates a concept that only that student can see. It is linked to shared concepts through `cross_concept_prerequisite`. The shared module map never changes because of one student's drop (E-010). Questions for an overlay concept are written lazily through the normal verification and stay practice-only until verified. Code, not a model, decides what a drop covers, what it assumes and what is unmatched; one cheap model call only clusters unmatched passages into candidate topics, and code checks that each cites passages and stays under a hard cap.

Reason: a shared map that any student's notes could grow would let one student's mistakes, or an injected note, change what everyone else is taught.

### D-41 Figures in pictures become separate `ai_described` passages
When a picture or scanned PDF is read, the transcript still holds only the text that is on the page, exactly as written; the model never summarises or adds to it. Each diagram, tree, table, code listing or circuit becomes its own passage (a `material_chunk`) with origin `ai_described`, holding the model's description and a structured form (markdown table, code block or parent-to-child list). Every passage has an origin: `text` (a text layer), `transcribed` (read from an image by a model) or `ai_described`. Anything that cites an `ai_described` passage says "described by AI". A student can re-read one file on demand ("Re-read this file"), which uses the same daily upload quota and model calls as a new upload; there is no bulk backfill.

Reason: a description is the model's interpretation and a transcript is the student's own text. Keeping them apart stops a description being quoted as if the lecturer wrote it.

---

### D-44 Chat-first Dev Mode: one conversation with the learner's study agent
Dev Mode opens on a chat with the learner's study agent, which is their own agent CLI (Claude Code, Codex, OpenCode or Antigravity). The agent talks in a chat column and opens the current work in a canvas beside it, with a goal header pinned above. Tasks are K-001 to K-009 in `08_EXECUTION_PLAN.md` (Phase 9).

- **Dev Mode only.** The web app is unchanged. The PRD's acceptance line (`01_PRD.md`: the system fails if it behaves like a normal chatbot) still holds for the web MVP.
- **Chat is the home view; the old views stay.** Today, Council and the course views (Draft, Study, Assessments, Readiness) are still reached from the sidebar.
- **The agent acts only through Tutorio's own tools.** Dev Mode already runs each CLI with Tutorio's stdio MCP server as its only tools. A new study-tool mode sits beside the authoring tools: read the course, goal and readiness; propose a setup; propose a diagnostic, practice or mock start; read the week plan.
- **Confirm before any data change.** A tool that would change study data records a pending card (proposed, confirmed or dismissed) and returns "waiting for the learner". Nothing changes until the learner confirms; the confirm runs the matching study action in the app. Dismiss changes nothing.
- **Code decides** (as D-5). Code grades answers and computes mastery and readiness. The agent never does.
- **One prompt per run.** Each chat message starts a run whose prompt carries the course state and the latest turns of the conversation, trimmed to a set size. CLI sessions are not resumed.
- **Plain-language steps come from Tutorio's own tool calls**, which the app sees for every CLI, not from stream-json, which only Claude Code provides. The full trace stays in the Run pane.
- **Same limits, no credits** (as D-39). Chat runs use the existing run limits and thinking level, with a chat stage in the run log. Dev Mode runs on the learner's own account.
- **Conversations are stored locally**, in the desktop SQLite database, created on start like the other desktop tables. A message carries text and an optional card reference.
- **New study fields, defaulted**: self-rated preparedness (1-5) and hours per week, beside the existing exam date and target percent, so existing courses load unchanged. Preparedness is separate from familiarity, which sets how the agent teaches.
- **Grade is derived, never stored.** It comes from the target percent on the UNILAG scale: A 70+, B 60-69, C 50-59, D 45-49, E 40-44, F below 40.
- **The week plan is computed in code** from topic weakness and weight, days left and hours per week. The agent narrates it.
- **UI**: a React bundle on `@tutorio/agent-ui`, built and embedded like the Run pane, within the app's content security policy. The approved look is spike variant C on branch `spike/chat-first-look`, a visual reference only; the UI is rewritten.

Reason: getting ready for an exam meant knowing which tab to open, and nothing asked where the learner stood or planned their week. A chat that drives the work fixes that, while confirm-before-change and code-owned grading keep the agent from changing study data or judging the learner on its own. Keeping the old views makes the change reversible.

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

### D-42 An accepted extra topic is a concept in the student's private overlay curriculum
Accepting a proposed topic (CD-005) creates a real `concept` in a per-student overlay curriculum, marked by `curriculum.owner_user_id`, with its own private `course`. `module_overlay` maps (student, module) to that curriculum and course, and `class_drop_topic.concept_id` and `accepted_at` link the topic to the concept. The concept's prerequisites are the shared concepts the drop covers, held in `overlay_concept_prerequisite`, so the shared map and its `cross_concept_prerequisite` rows never change. Question writing, sessions, mastery and key rules then run on the overlay concept unchanged: `generateConcept` resolves it through an owner-checked lookup, and unverified questions stay practice-only.

- **Why a private curriculum:** the curriculum is the isolation unit for questions and sessions. A `module_concept` row would put the concept, and its generated questions, in front of every student on the module. Course lists, admin counts and the staff key review queue skip curricula with an owner.
- **Deleting a drop keeps the concept.** The student has already spent question-writing calls on it, and may have practised it, so the concept and its prerequisites stay. Only the passage grounding taken from the deleted notes goes with them.
- **Cap:** 5 accepted topics per student in a rolling day, because each one costs question-writing calls. Accepting the same topic twice is one concept.

Reason: a shared map that one student's notes could grow would change what everyone is taught (D-40). Giving each student a private curriculum reuses every existing rule for questions and mastery without a second code path.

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

### D-43 Custom modules are private to their owner, and their map grows from drops
Decision: a student can add their own module (`module.owner_user_id`). It is visible only to its owner: catalogue listings, compulsory enrolment, role scopes and link seeding all filter on `owner_user_id is null`, and `getModuleForUser` and enrolment treat another student's custom module as not found. Uniqueness is two partial indexes (catalogue: institution and code where owner is null; custom: owner, institution and code), so one student's code never blocks the catalogue or another student. A custom module's map grows instead of being rebuilt: when a drop is ready and the module has no map, or the drop has passages that match no concept, one planner call proposes new concepts (at most 8 per drop, at most 30 in total), and code checks keys, duplicates and cycles before appending them. The drop's `map_extended_at` makes this happen at most once per drop. The 6-concept minimum does not apply to growth.
Reason: the shared map must never grow from one student's notes (D-40), but a student's own module has no one else to affect, so growing it leaks nothing. The minimum of 6 exists to make a first map useful; a custom module starts empty and gains a few concepts per class, so a floor would reject exactly the small drops it is meant for.
Status: built (migrations 0044, 0045): owner-aware reads, create/delete service with a daily cap counted from an append-only `custom_module_log`, and drop-driven map growth (`validateGrowthPlan`, `appendModuleConcepts`). Web UI follows.
