# 08 — Execution Plan & Task Split

`TASK_BOARD.json` mirrors this document. When one changes, update the other in the same commit.

## Operating model

Use one primary implementation branch/worktree and clearly separated feature branches/worktrees when parallel work is required.

### Development roles

These are roles for the coding agents building the product. They are independent of which LLM the product calls at runtime.

| Role | Model | Primary responsibility | Examples |
|---|---|---|---|
| Architect | Claude Opus 5.5 | Reasoning, architecture, hard debugging, final review | PRD decisions, architecture review, difficult failures |
| Builder | Claude Sonnet 5.5 | Production implementation | frontend, backend, orchestration, integrations |
| Scout | Claude Haiku 5.5 | Research/exploration + small implementation | repo search, API reconnaissance, tests, migrations, small fixes |

---

## Phase 0 — Architect: architecture and planning

### O-001
Review this entire document pack.
Deliver:
- remaining contradictions
- missing requirements
- architectural risks
- MVP cuts
- recommended implementation order

### O-002
Define exact MVP domain model and session state machine (starting from `02` and `04`).

### O-003
Define agent contracts and JSON schemas.

### O-004
Define evaluation benchmark and golden dataset format.

### O-005
Approve final technical plan, including:
- runtime LLM provider and tier-to-model mapping (not Anthropic at launch)
- ORM/query layer
- auth approach
- deployment target

**Output:** `docs/reviews/architect-mvp-architecture.md`

---

## Phase 0b — Content

### C-001
Author the recursion curriculum seed: concepts, prerequisites, question bank (with variant groups and transfer items), rubrics, authored hints, misconception catalog. Architect drafts; a human reviews every answer key. Pre-check 18 December 2026: 57 of 61 keys were recomputed in the sandbox and all match (`HUMAN_REVIEW_SHEETS.md`); the person still signs off every key and rubric. Flagged for the reviewer: `rc-transfer-2`'s `shorter` criterion may fail a correct reverse that shortens by 2 per call.

### C-002
Author the golden evaluation dataset for recursion (see `06_EVALUATION.md`). Must include human-written items, not only model-generated ones.

---

## Phase 1 — Scout: repository reconnaissance

### H-001
Inspect existing repository structure.

### H-002
Identify existing auth/database/UI/API conventions.

### H-003
Find relevant dependencies and reusable utilities.

### H-004
Research the chosen runtime provider's SDK/API requirements (structured output, timeouts, rate limits, data retention).

### H-005
Produce implementation map without modifying production code.

**Output:** `docs/research/repo-map.md`

This phase should happen before the Builder starts broad implementation.

---

## Phase 2 — Builder: foundation

### S-001
Application shell.

### S-002
Authentication.

### S-003
Database schema/migrations.

### S-004
Course/topic/session APIs.

### S-005
Basic learning-session UI.

### S-006
AI model gateway abstraction (tiers, provider adapter, config mapping).

### S-007
Structured agent invocation (schema validation, AgentRun recording).

---

## Phase 3 — Builder: core learning loop

### S-008
Diagnostic flow.

### S-009
Teacher agent.

### S-010
Practice-question selection from the question bank.

### S-011
Answer evaluation (deterministic + LLM rubric grading).

### S-012
Error diagnosis.

### S-013
Hint ladder.

### S-014
Reteach/retry/transfer loop.

### S-015
Mastery update rules and MasteryEvent audit trail.

### S-016
Persistent progress and basic dashboard.

## Phase 3b — Open topics: generated courses (MVP)

Any topic the student names gets a generated, verified course that is reused for later students with the same request (D-8 in `02_SYSTEM_ARCHITECTURE.md`). Generation is enabled for basic programming and mathematics first; other domains follow once G-009 passes. Stage 1 is G-002 to G-005.

### G-001
Design open-topic course generation and record D-8. Contracts for the topic request, generated concept map and generated questions; verification rules; reuse key; storage as an ordinary curriculum.

### G-002
Topic intake and concept-map planner with domain gate. Planner agent (reasoning tier) classifies the domain and drafts a 2–6 concept map ending in the target. Only enabled domains (programming, math) proceed; others get a clear refusal. Topic text is fenced as untrusted data.

### G-003
Question generation and verification. Examiner agent per concept (parallel); structural checks; independent solve by a solver agent that never sees keys; leak check on hints; one regeneration per failing concept; clear failure otherwise.

### G-004
Store and reuse generated courses. Generated courses stored as curricula with namespaced ids and status `generated`; keyed by canonical topic, goal and level; race-safe create-if-absent; reuse makes no LLM calls.

### G-005
Topic entry screen and generation progress. Start-course form takes a free-text topic, goal and level; the hand-authored recursion course stays available; clear messages for unsupported topics and generation failures.

### G-006
"I don't know" answers. Diagnostic and practice offer "I don't know": recorded as incorrect without error analysis, so students are not pushed to guess.

### G-007
Diagnostic answers only steer. Diagnostics never use transfer items, so (since PROFICIENT needs a transfer solve) a diagnostic can raise a concept at most to DEVELOPING: it routes the session but cannot award proficiency, which limits the damage of an undetected wrong key. Applies to every course; excluding diagnostic answers entirely was rejected because the session would then forget prerequisites the student had just shown.

### G-008
Top up a generated question bank when it runs low. When practice for a generated concept is close to exhausted, generate and verify more questions instead of ending the concept.

### G-009
Benchmark generated courses for programming and math. Golden set of topic requests; score concept maps, key correctness and rubric quality against human review; gate enabling further domains on the result. The harness and gates are in `06_EVALUATION.md`; the run against real models and the key review are the remaining human steps. The review pre-check needs `benchmark-results/review.model.csv` from the real-model run, which is not in the repository.

### G-010
Sandboxed execution to verify generated code questions. Run generated code in a sandbox to compute the key instead of relying on the independent solve. Moved forward from Phase 6.

### G-011
Layered answer-key verification (see `docs/LOGBOOK.md`, entries 9 to 14). Structural rules reject malformed drafts; maths keys are recomputed by a hidden solution program run in the sandbox; every maths key must also survive an independent solve by a different model family (the `verifier` tier, DeepSeek V4 Flash); per-course token and call budgets and per-model output caps bound the cost. Remaining: student-behaviour flagging and a report-question button (post-launch), and a monthly human sample.

### G-012
Spaced review (unlocks MASTERED). A PROFICIENT concept is due for review 7 days after it became PROFICIENT; each passed review widens the gap (7, 21, 60 days). One independent correct answer at least 7 days after PROFICIENT earns MASTERED. REGRESSED still needs two incorrect answers in a row. `review` is a next-action; `next_review_at` is stored on the mastery record.

### G-013
Review mode. Done: a review session serves one fresh question per due concept (at most 5, curriculum order). Selection is in `packages/core/src/review.ts`: unseen variant groups only, never a transfer item (so one answer cannot count twice), and hints capped at the nudge (`REVIEW_HINT_CAP`) so a review answer stays independent; the tutor is closed during a review for the same reason. Each answer is recorded as ordinary evidence and the existing G-012 rules decide MASTERED and `next_review_at`. The session state machine has a `review` mode (`start_review`, `review_next`; no reteach, retry or transfer). Screens: `/review`, the review question, feedback and results, and dashboard and course due-review entries that open it.

### N-001
Study notes. A student can ask the Teacher for a per-concept study summary and export it. Notes are grounded in the verified question bank and the misconception catalog, not free generation. The G-013 dependency is relaxed: notes need no review-screen code. Notes gate on DEVELOPING or higher, cap at 10 per day, and render an allowlisted visual set as deterministic SVG.

## Phase 3c — Screens

Screen-by-screen plan in `10_SCREEN_PLAN.md`. U-001 to U-004 are MVP, in that order; U-005 and U-006 are post-MVP. The Review session screen is G-013.

### U-001
Done: the form also takes a domain hint (used only to suggest the closest supported topics on refusal) and validates the target date (today to five years); the date was already stored on the course, so no migration. A dedicated generating screen with honest step copy; refused, daily-limit (with the time another attempt becomes possible) and failed states are built from service error codes, never provider text. Start course and generating screens. Start-course form (topic, goal, level, self-confidence, target date, domain hint), a dedicated generating screen with progress copy, and refused, limited (daily cap) and failed states with friendly messages. Extends G-005.

### U-002
Done: every session screen carries the context bar (stage, what, why, next) built from state alone; hints show their level and what each gives; the full solution is gated behind a warning that growth pauses; feedback shows the answer given and hint level; the mastery update shows evidence, what is missing, mix-ups and what it unlocks; a failed load shows a retry. Learning session sub-states. Designed screens for diagnostic, prerequisite check, teaching, practice (by answer type), progressive hint reveal, inline feedback, mastery update, and paused/completed/failed, with the "what, why, what next" context bar.

### U-003
Done: `/courses/[id]` (progress, target date, study queue, concept cards with status), the concept page (evidence, remaining weakness, mix-ups, review schedule, recent answers, then the study notes), and `/learn/[id]/summary`. Course detail (`/courses/[id]`), Concept mastery page and Session summary. Progress header, concept list with mastery badges, study queue, evidence and remaining weakness per concept, end-of-session recap.

### U-004
Done: next-best action card (reviews first), resume strip, per-course badges and progress, plain-language weak areas, recent activity, first-run empty state, load error with retry, and the due-reviews list. Dashboard rework. Next-best action card, resume strip, per-course mastery badges, weak areas in plain language, recent activity, first-run empty state and load error, and a hidden "reviews due" slot.

### U-005
Settings (post-MVP). Profile, password, sign out; account deletion only if `07_SECURITY_PRIVACY.md` requires it. Done: `/settings` changes the name and password (other devices are signed out) through Better Auth and signs out; account deletion is not built.

### U-006
Admin review queue (post-MVP, internal only). UI for the template and fact-card review queue that already exists in the backend. Done: `/admin`, open only to accounts listed in `ADMIN_EMAILS` (others get a 404), shows totals, the last 24 hours of AI calls and cost, and the entailment review queue with accept and reject.

## Phase 3d — Input, output and tools

Plan and rules in `11_INPUT_OUTPUT_AND_TOOLS.md`. The orchestrator calls tools, not the model; photos, uploads and speech become text before grading. Wave 1: T-001 (with the gateway half of T-009), T-002, T-003, T-007, T-008. Wave 2: T-010, the screen half of T-009, T-005 (storage stubbed), T-011; then T-004. T-012 (ask the tutor) follows.

### T-001
Gateway attachments and capability flags. Provider requests can carry images and documents; each target declares what it supports (image input, document input, streaming); failover skips targets that lack a capability the request needs, and the request fails clearly when none qualifies.

### T-002
Maths checker tool. SymPy in the Pyodide sandbox decides expression equivalence and unit conversion for exact-value maths answers, so equivalent forms are marked correct without an LLM.

### T-003
Run student code. A code-editor answer type for programming questions; student code runs in the sandbox with a timeout and output cap, and its output is compared with the key. Moved forward from Phase 6 item 2.

### T-004
Photo of handwritten working. Practice questions accept a photo; the `fast` tier transcribes it (T-001); the student confirms or edits the text; the rubric Evaluator grades the text. The image is not stored after transcription and never logged.

### T-005
Upload notes, syllabus and past papers. Storage starts behind an object-store interface with a local implementation; the Neon object storage adapter is written but untested until credentials exist. Done with storage stubbed (migration 0009); search is Postgres full-text, vector search waits for gateway embeddings. PDF, Word and photos go to object storage; text is extracted and mapped to concepts; retrieval over the student's own notes uses Postgres vector or hybrid search; uploaded text is fenced as untrusted data. Moved forward from Phase 6 item 5.

### T-006
Security and privacy rules for uploads, photos and voice in `07_SECURITY_PRIVACY.md`: retention, faces and personal details in photos, no raw uploads in logs, size and type limits.

### T-007
Voice input. A microphone button on text answers uses the browser's Web Speech API; the transcript fills the answer box for the student to edit before submitting; the button is hidden where the API is unsupported. No audio leaves the browser through our servers.

### T-008
Read-aloud. A play/stop control on teaching text and feedback uses the browser's speech synthesis; it reads prose and skips code blocks and formulas it cannot pronounce.

### T-010
Working and final answer (see `11_INPUT_OUTPUT_AND_TOOLS.md`). Any valid method and any equivalent final answer is accepted. Questions may list several accepted answers or an answer set, compare equations by meaning, and ask for a form; the right value in the wrong form is `partially_correct`. Students can show working one step per line; SymPy checks each step against the previous one and feedback names the first step that does not follow. The final answer decides the outcome; mastery rules are unchanged.

### T-011
Fetch the SymPy and mpmath wheels at install time from the pinned Pyodide release, verify their sha256 against the pinned lock, and keep them out of git. A missing wheel leaves the maths checker off, so grading falls back to exact match. Done: `packages/learning/scripts/fetch-pyodide-wheels.ts` runs on `bun install`; deploy and CI builds run `bun run --filter @tutorio/learning wheels:check`, which fails if the wheels are missing.

### T-012
Ask the tutor (Socratic Tutor, `03_AI_ORCHESTRATION.md`). Done: an "Ask the tutor" panel on teaching, practice, feedback, re-teach and prerequisite screens. Each message is one `fast`-tier call under the session's call budget; the reply prefers guiding questions, stays on the current concept, and is replaced if it contains the current question's answer, so it is no way around the hint ladder. The conversation is kept in the browser only and is not stored; it never affects grading or mastery.

### T-009
Stream teaching prose. Done: gateway half with T-001 (`gateway.stream`), screen half via `streamExplanation` and the `/api/learn/[sessionId]/teach` route. The gateway can stream a completion; only the prose fields of teaching replies stream to the screen; the full reply is still validated against its schema before it is saved or used, and a validation failure replaces the streamed text with the friendly error path. Only one request generates a pending explanation: it takes a 60-second claim in `session_data` (version-checked, so this holds across app instances and processes); duplicates wait for its result, and a request abandoned mid-stream releases the claim so the next visit generates at once.

## Phase 3e — MVP close-out

What stands between a working loop and a release decision: everything the loop does is visible on screen, review sessions exist, model choices and prompts are checked, and the human reviews are ready to run. Q-001, Q-002 and Q-004 end in steps only a person with provider keys or subject knowledge can complete, so they finish as `awaiting_human_review`.

### Q-001
Real model ids per tier. The OpenRouter entries in the gateway config are placeholders. Choose ids from benchmark evidence only; until a person has run `bench:models` with keys, the placeholders stay marked and `docs/MODEL_SELECTION_RUNBOOK.md` gives the exact commands and pass criteria. Status: awaiting human review. No repository evidence supports an OpenRouter id, so none was proposed; the runbook is `MODEL_SELECTION_RUNBOOK.md`.

### Q-002
Prompts checked against real models. A single command (`bun run check:prompts` in `packages/learning`) runs every runtime role's prompts against the configured tiers, validates each reply against its schema and the answer-leak rules, and records a dated result. It is verified against the fake provider; the run with real keys is a human step. Status: awaiting human review. Built and verified against the fake provider (46 runs pass; negative cases fail as they should); the run with real keys is a human step in the same runbook.

### Q-003
Report a question, and flag suspect questions. A report button on every question (reason and optional note, rate-limited, scoped to the student's own sessions) and a deterministic flag for questions with anomalous outcomes (for example strong students failing them at an unusual rate). Both feed the review queue at `/admin`. Done. Migration 0013 adds `question_report` and `question_flag`. Reports: one per student and question, 10 per day, only for questions shown in the student's own session, with the note visible to admins only. Flags: `flagQuestions` in core (strong students failing at least 50% and 30 points above their own baseline on the concept's other questions, or nobody passing, with minimum data), recomputed on demand from `/admin`. Neither changes a key, a grade or mastery. Review round 1 (migration 0014): a student may report a question again once the earlier report is no longer open (one open report per student and question; the daily limit still counts every report), and an admin can retire a question (`retired_question`, with who and when) so selection never serves it again in practice, retry, transfer, diagnostic, review or notes worked examples; retiring closes its open reports and flags. Past attempts and mastery are not recomputed; voiding them is a follow-up.

### Q-004
Prepare the human key reviews: review sheets for the C-001 recursion keys and four rubrics, and for the G-009 rows the model review flagged plus a random sample. Nothing is reviewed here; the status stays `awaiting_human_review`. Status: awaiting human review. Sheets are generated by `bun run review:sheets` (see `HUMAN_REVIEW_SHEETS.md`); nothing has been reviewed.

### Q-005
Browser run-through. A reproducible Playwright script walks sign-up, start course, diagnostic, teaching, practice, hints, feedback, transfer, mastery, review session, dashboard, course and concept pages and the notes print view against the in-process database and a fake provider, and saves dated screenshots and a validation record. Done. `cd apps/web && bun e2e/run.ts`; evidence in `e2e-2026-11-08/` and `E2E_VALIDATION_2026-11-08.json`.

## Phase 3f — Redesign and adaptive capability
The product looked like a form stack and claimed adaptivity instead of showing it. This phase gives it one visual system with dark mode, a session layout built for phones and desktops, a landing page that demonstrates the product, a continuous learner model behind selection and display, and progression the learner can chase that is earned only by evidence. Mastery states are still decided by the rules in `computeMastery` alone.

### R-001
One token layer in `globals.css` (surfaces, ink, lines, accent, status, mastery pairs, spacing, type, radii) shared by the landing page and the app. Dark mode follows the OS unless the learner picks a theme with the app-bar toggle (`data-theme` on `<html>`, set before first paint). One filled primary per screen, outline secondary, text tertiary. Done.

### R-002
`view-frame.tsx`: a sticky top bar (course, concept, stage, progress, overflow menu holding pause and summary), the stage, and a rail with a collapsible "Why this step" (open the first time a stage is met), the hint ladder and the tutor. On mobile the rail stacks under the stage and the primary action is pinned to the bottom. The hint ladder states every rung's cost before it is used; confidence is a segmented control; the starting check hides the working field. Done.

### R-003
New positioning ("Know it, or know you don't."), a real practice frame with the hint ladder, the six-step session, a mastery evidence card, an honesty block and FAQ. `_landing/mini-check.tsx` serves three real recursion items (one per early concept), checked in the browser with no account or model call, and names the learner's starting point. The Wispr-style promo bar, marquee and before/after cards are gone. Done.

### R-004
`core/learner-model.ts`: Bayesian knowledge tracing (hints, admitted guesses and difficulty weight the evidence) plus an FSRS-style stability that grows only when recalled after a gap. Strength = knowledge x predicted recall, shown with words, and only once a concept has three counted answers. Misses earn no learning credit. Target difficulty rises by knowledge thresholds and at most one step per answer. Computed from attempt history like the mastery rules, so there is no new table; `computeMastery` stays the only thing that changes a state. Parameters are starting values to recalibrate on real data. Done.

### R-005
`selectQuestion` takes `targetDifficulty` and serves the unseen question closest to it (easier first on ties); the service derives it from the learner model. Retry and transfer constraints are unchanged and diagnostics ignore it. Done.

### R-006
`reviewSchedule`: a decisive miss once a review is due brings the concept back after `RELEARN_DAYS` (1). The pass that repairs it is a relearning pass, not a review pass: it restarts the 7/21/60 ladder at the first rung, and earlier passes are dropped, so MASTERED is never earned the day after a slip (found in review round 1). A miss before the review is due does not move the schedule. Done.

### R-007
`core/progression.ts`: the streak counts days with at least one solo correct answer (hint level 1 or less), never logins; the daily goal counts today's solo answers, raised by due reviews; milestones are earned only from solo answers, transfer solves, mastery states and streak length. Days follow the learner's time zone (a `tz-offset` cookie set by the app bar). Shown on the dashboard; the feedback screen shows what each answer did to strength. No points for activity. Done.

### R-008
`calibrate` compares stated confidence with results (Brier score, confident misses, correct guesses) and gives one sentence of advice once four rated answers exist, over the last 20 rated answers. Shown on the mastery update and the dashboard; it never affects a grade or state. Done.

### R-009
The dashboard becomes "Today": streak, daily goal, proficient count and reviews due, the next best step, resume strip, courses with per-concept strength, and a side panel of milestones and weak spots; empty sections are hidden. The course page becomes a concept map grouped as up next, unlocks after its foundations, and done for now. Done.

### R-010
A learner who has shown nothing of a concept yet (no correct or partly correct answer, including someone who answered "I don't know" throughout the starting check) gets, after the usual lesson, a fully worked example and a similar problem worked to all but its last step. The learner writes the last step, then reveals and compares; independent practice follows. The completion is a self-check, never graded and never evidence, because its final step is model-written. It is a separate call on its own role (`teacher.explain_worked`), so a failure leaves the lesson intact, and it runs only when the session keeps four calls in hand. Done.

### R-011
The tutor prompt lists the concept's catalogued mistakes and may name one the learner's own message clearly shows; code keeps only ids from that list. `recordChatMisconceptionSignal` opens a first sighting as active with no graded evidence (so teaching addresses it) and counts later ones in `chat_signal_count` (migration 0015); a mix-up resolved by graded answers is never reopened by chat. Grades and mastery are untouched; the dashboard labels these as noticed in chat. Done.

### R-012
`bun run bench:teaching` in `packages/learning` runs 12 teach, worked-example and reteach cases through the app's prompts, roles and tiers. Deterministic rules check length, an invitation to try, bank-answer leaks, that a reteach addresses the diagnosed mistake, and that a worked example has two distinct problems neither of which is the bank question; a rubric judge on the verifier tier scores accurate, grounded, one idea, invites an attempt and worked steps correct, against gates in `TEACHING_GATES`. A failed call or judge is a problem, never a pass. Verified against the fake provider; the run with real keys is a human step. `core/learner-sim.test.ts` replays scripted learners (always right, always wrong, guesser, hint leaner, solution copier, lapser, crammer, daily learner) through the learner model and mastery rules, so a recalibration cannot quietly reintroduce the review round 1 bugs. Done.

### R-013
"Fading soon" on the Today page: `forecastFade` lists concepts whose learner-model strength drops to a weaker label within two days if left alone (only concepts with a shown strength of at least "Getting there"), soonest first, with "by Friday" in the learner's time zone and a one-click check to keep each one. Same memory model as the strength meter, so the warning is its own prediction. Done.

---

## Phase 3g — Study materials, past questions and exam prep
Plan and rules in `12_MATERIALS_AND_EXAM_PREP.md`; decisions D-9 to D-11. Build plan for the remaining tasks, with contracts, file ownership, waves and decisions D-12 to D-33: `14_PHASE_3G_BUILD_PLAN.md`. Order of work and local-run notes from 2026-11-24: `15_LOCAL_HANDOFF.md`. First target: UNILAG Computer Science 100 level, both semesters, first semester built first. Pilots: MTH101, LAG-CSC103, COS101, GST111. Run Q-001 and Q-002 before or alongside wave 1.

### E-001
Record D-9 (modules grounded in materials), D-10 (answer status and re-grading) and D-11 (assignment modes) in `02_SYSTEM_ARCHITECTURE.md`, with the plan in `12_MATERIALS_AND_EXAM_PREP.md`. Done with this plan.

### E-002
`module` (institution, programme, level, semester, code, title, units, compulsory or elective) and `module_enrolment`, plus a My semester screen. Seed the UNILAG Computer Science 100 level modules: the eight first-semester modules now, and the second-semester modules once their titles and units are confirmed (titles, units and outline topics only; concept maps come from E-004). Done: `module` and `module_enrolment` (migration 0016), the eight first-semester modules seeded idempotently from `packages/content/src/unilag-cs-100l.ts` by `db:seed`, and the /semester screen (enrol, unenrol, enrol in all compulsory courses, total units). PHY107 has no outline yet, so its topic list is empty. The topic-first flow is unchanged.

### E-003
Extend T-005 uploads with a type (`syllabus`, `notes`, `past_paper`, `mark_scheme`, `assignment`, `other`), chosen by the student with a model suggestion, and attach uploads to a module. Done: `material_upload.kind` (existing uploads backfilled to `notes`) and `module_id`, with exactly one owner (course or module) enforced on uploads and chunks (migration 0018). The type is preselected from the filename by deterministic rules in `packages/core` and confirmed by the student. Module materials page at /semester/[moduleId]: only enrolled students can upload; a student who unenrols keeps access to list, download and delete their own files.

### E-004
Run the D-8 planner on a module's syllabus and notes (fenced as untrusted data) to build its concept map, with each concept linked to its source chunks. Falls back to notes and past papers when there is no syllabus. The domain gate and D-8 verification still apply. Done (migration 0021): one shared concept map per module from its outline or notes (`module.planner`, reasoning tier, fenced input, validated in code: unique keys, no cycles, 6 to 30 concepts), module courses per student, lazily generated concept questions, chunk mapping, and a Postgres job queue (`claimJobs` with SKIP LOCKED, retries with backoff) run by `POST /api/jobs/tick` (header `x-jobs-secret`, `JOBS_SECRET`) and by `after()` on the page. Production needs `JOBS_SECRET` and a cron calling the tick every minute.

### E-005
Split past papers into question items: sub-parts, shared stems, marks, type, MCQ options, cropped diagrams, source metadata, concept tags and a near-duplicate fingerprint. Items start private and `unkeyed`. The student checks the extraction on a review screen. Done (no migration): `past_paper` uploads are extracted by a job (windows of 15,000 characters, D-33 budget, fenced input) into private draft items; the student checks the split (edit, split, merge, delete) and confirms, which merges their own duplicates (`sameQuestion`) and turns printed answers into mark-scheme evidence. Every item needs a topic before confirming. Practice grades only `proposed` and `verified` keys; others are saved as insufficient evidence with the unverified notice. Deleting the file withdraws its evidence and releases its items. Model output from paper calls is never stored (D-35).

### E-006
`key_status` (`unkeyed`, `proposed`, `verified`, `disputed`) and `question_key_evidence`. The verification rules from `12_MATERIALS_AND_EXAM_PREP.md` are implemented in code in `packages/core`. Selection and mastery use only `verified` items; others are practice, labelled unverified. Done (migration 0020): `resolveKey` in `packages/core/src/key-status.ts` decides status in order (human, open report, legacy, mark schemes, then by key class); `key_status`/`key_class` on questions with key evidence in `repo/keys.ts`; five past-question tables in `schema/past-questions.ts`; `attempt.session_id` nullable with `mode`; a wrong-answer report disputes the question at once; only counting keys reach mastery, selection and progress (`countsAsEvidence`, `servableCurriculum`); `recordEvidenceAttempt` for attempts outside sessions; `KeyStatusBadge`. Past and assignment items are governed by key status, not `verification_tier`.

### E-007
A background job that matches mark schemes to questions, runs SymPy and the sandbox, makes two independent solves on different gateway targets, generates marking points for open questions, and runs the AI `key_reviewer`. Each result is recorded as evidence. A per-module budget applies. Done (migration 0022): a `keys.resolve` job per item and a sweep every 10 minutes write key evidence by class (sandbox for code, a formalised SymPy program plus an independent solve for computable items, two solves from different providers plus a reviewer for closed items, capped marking points plus a reviewer for open items); the gateway's `avoid` option and `runAgentWithRun` record which provider answered; mark schemes link to a paper and match by question number. Budgets: 5 calls per run, 3 runs per item per 24 hours, 300 calls and 2,000,000 tokens per module per day.

### E-008
Add a `teacher` role, granted by admins and optionally scoped to institution and module codes. Extend `/admin` and the Q-003 queue with `proposed` and `disputed` items showing all evidence side by side, sorted by students affected. Decisions are logged; admins can override teachers. Done: Admins can grant and revoke institutional teacher access. Scoped reviewers can inspect anonymized key evidence and record decisions, and admin overrides take precedence. Migration 0025 adds the role grants and preserves weighted keys and the original legacy key for Clear.

### E-009
When a key is verified, changed or retired, re-grade affected attempts, recompute mastery by appending `MasteryEvent`s, and notify affected students. Also voids attempts on retired questions (Q-003). Done: Re-marks attempts after key changes, replays mastery with an audit trail, voids retired questions, and shows private progress notices. The project owner will test the flow in the product.

### E-010
Opt-in sharing of extracted past questions with students taking the same module code at the same institution. Shared items carry no uploader identity, and fingerprint merges combine evidence. Withdrawal follows the rules in the plan. Notes, mark schemes and assignments are never shared. Done: Integrated opt-in class sharing, anonymous shared questions, safe withdrawal, and live access and key checks before grading. The project owner approved review commit 7295218.

### E-011
Per concept: how often it appears, marks, styles and recency, from past papers and the syllabus. Priority = exam weight times (1 minus estimated mastery), computed in code and added to the next-action policy (D-5). Shown on the module page. Done: Visible confirmed past papers drive the Most tested section and module study priority. The session can advance to the highest-priority ready topic.

### E-012
Extend N-001 notes to ground in the student's uploads with page citations, and add a module summary sheet and per-topic revision sheets. The AI notice appears in the page and in exports. Done: Concept notes and module sheets cite validated passages from the student's uploads, preserve saved prose after source deletion, and offer a rebuild. Migration 0023 adds PDF page ranges, course-scoped notes, sheet storage, and a shared generation allowance.

### E-013
A per-assignment toggle, remembered, defaulting to Guided. Guided gives concepts, hints, working checks and draft feedback. Help gives a worked solution, recorded as assisted with no mastery increase, followed by a similar question to try alone. Done: Students can confirm private assignments, use Guided hints and feedback, and view worked solutions in Help. Later Help answers are recorded at hint level 5 and leave mastery unchanged.

### E-014
An onboarding statement that Tutorio is an AI and can make mistakes; a short line under teaching, notes, feedback and tutor replies; a footer in exports; a stronger label on unverified questions and rubric grades. Report a mistake on questions, feedback, teaching and notes; question reports reuse Q-003 and mark the question `disputed`. Done: shared notice copy in `packages/core/src/ai-notice.ts` (with a `variant` map ready for E-006's unverified label); a sign-up sentence, a dismissible first-use notice on the dashboard, a quiet line under teaching, feedback, tutor replies and notes, a stronger label on AI-graded feedback, and a footer in exports and print. A `content_report` table (migration 0019) with one open report per student and target and a daily limit; reports appear in a new /admin section without the student's identity.

### E-015
A timed mock built to the blueprint from `verified` questions only, with no hints or tutor. Marked to keys or marking points. Ends with readiness per topic and a study plan. Results count as transfer evidence under the existing mastery rules. Done: Added timed mocks drawn from verified past questions with a server-enforced deadline, resumable answers, transfer evidence, and a scored study plan.

### E-016
Add the `communication`, `computing` and `social_studies` domains, and statistics under `math`. Each must pass the G-009 generation benchmark before it is enabled. LAG-CSC103 is taught in C (E-018). LAG-CYB105 uses SPSS: SPSS questions are verified by recomputing the statistics in the sandbox. Built: the `communication`, `computing` and `social_studies` domains (factual: multiple choice and single-token answers) are planned, generated and benchmarked but stay off in production until the G-009 run and human review; `GENERATION_EXTRA_DOMAINS` enables them outside production only. Factual module concepts are written from the module's fact cards when it has any (grounded practice plus an examiner-and-solver transfer item); `bun run --cwd packages/learning facts:import <file>` imports cards. Statistics prompts follow SPSS conventions, and programs using `statistics`/`mpmath` run with the maths stack loaded. C courses generate C programs only. Awaiting a person: `bench:generation -- --domain communication,computing,social_studies,statistics` with real keys, and the human review.

### E-017
Compare rubric grading on GST111 and other open questions with human marks before any rubric-graded question counts toward mastery. Results go in `EVAL_SUMMARY.md`. Built and tested with synthetic data: `packages/learning/src/rubric-eval/` (`bun run --cwd packages/learning eval:rubric <csv...>`, `--fake` for the synthetic fixture) grades answers through the production evaluator and computes the D-32 bar (agreement, weighted kappa, false-correct rate over human-incorrect answers, per-criterion floor, sample size). The gate never opens on synthetic markers. Done within the launch scope. D-37 removes the GST111 answer collection and live rubric evaluation from this release. Written answers assessed against open keys remain practice only.

### E-018
C in the sandbox for LAG-CSC103: a C compiler or interpreter running in WebAssembly under the same limits as G-010 (no network, no files, timeout, output cap), used to verify generated and extracted C predict-the-output questions and to run student C code (T-003). Until then, C questions rely on independent solves and student C code is not run. Done: clang compiled to WebAssembly (`@yowasp/clang` 21.1.4-3, exact pin) under a WASI shim, in a fresh child process per student run under the Node permission model; compile 10 s, run 3 s, output cap, 64 MiB memory, at most 2 C children at once with a queue. `Question` gains `language`, `code_input` and `code_files` (migration 0017). Generated C drafts are kept only if they compile, exit 0, print the key and raise no unsafe warnings; drafts that depend on the wasm32 platform (`sizeof(long)`, pointer size, char signedness) are dropped. Students see the first 3 compiler errors as `line N: message`. The toolchain is traced only into the routes that run code (about 98 MB each). See the C sandbox section of `11_INPUT_OUTPUT_AND_TOOLS.md`.

### E-019
Prerequisites across modules: concept-map links between modules (for example MTH102 integration → PHY102 Gauss's law), used by the diagnostic and the next-action policy, so a gap is taught from the module it belongs to. Done: Validated cross-module links show a prerequisite offer after diagnostics, repeated misses, and advances to a new concept. Students can start the destination module or continue locally. Migration 0024 backfills the first-semester pair.

### E-020
Semester plan: a `timetable` upload type, an exam date per module, and study priority from the blueprint, weakness, credit units and how close the exam is, computed in code (D-5). Shown on the home screen. Done: Students can confirm or edit private timetable proposals and maintain one active date per module. Today ranks ready courses by mastery, exam weight, credit units and exam urgency.

### E-021
CSC106 in Python and C: the student chooses a language; code questions exist in both languages; algorithm trace questions are language-neutral and verified against a reference implementation in the sandbox. Done: Enrolled students can choose and change Python or C. The course bank tags each language and includes neutral algorithm traces verified by reference programs. An isolated CSC106 fixture verifies generation, selection and choice without seeding an unconfirmed course.

### E-022
CSC104 web: SQL questions run in SQLite inside the sandbox; JavaScript questions run in their own sandbox under the G-010 limits; HTML, CSS and PHP questions are keyed by grounding and agreement. Done: Added packaged SQLite and QuickJS runners, canonical SQL table grading and a multiline answer form. Drafts use independent solve evidence if a runtime is unavailable. HTML, CSS and PHP remain non-executed.

### E-023
Follow-ups from E-006: merge visible past items into the diagnostic chosen at session start and into the reload after a generated top-up (today only `loadCtx` merges them); and stop a re-seed of an authored curriculum from overwriting a human-verified `expected_answer`. Done: Initial diagnostics and post-generation reloads use visible past papers for each learner. Authored re-seeding preserves a human-verified key and marking data.

## Phase 3h — Frontend redesign (semester-first)
Plan and rules in `13_FRONTEND_REDESIGN.md`; reference screens in `docs/design/semester-redesign/`. V-001 first, then V-002 to V-004 in parallel. Presentation only: grading, mastery, quotas and access rules do not change, and no screen shows data the backend does not provide.

### V-001
Design system and app shell: the button system (primary, accent, secondary, quiet, row) and highlight card in `globals.css`, a phone bottom tab bar (Today, Semester, Review, Me) and top bar on wide screens, the landing page, sign-up and sign-in restyled to the design. No text links for actions. Done: button system (`.btn` with `-primary`, `-secondary`, `-quiet`, `-accent`; `.btn-sm`, `.btn-lg`, `.btn-block`; `.icon-btn`; `.row-link`; `.highlight-card`), forest and mint tokens with dark values, a bottom tab bar on phones that is hidden inside learn sessions, top-bar navigation on wide screens, and the landing and auth pages restyled with copy limited to what exists today.

### V-002
Semester screens: Today (`/dashboard`) with a "Start here" card driven by the existing next action, today's due reviews and enrolled courses; first-visit semester picker; My semester; the course page; and materials upload with the type tiles. Page styles in their own CSS file. Done: Today's "Start here" picks, in order, a due review, the stored recommendation, an open session, semester setup, or adding files to the first enrolled course without any; enrolled courses show as tiles with real file counts. /semester has a first-visit picker (only UNILAG CS 100L first semester is selectable) and compact rows with an Enrol/Enrolled toggle; the course page has outline topics, material tiles, the upload form and the backend-section registry; upload kinds are a native radio group drawn as tiles. Topic-course pages use the button system.

### V-003
Learning screens: teaching, practice, feedback (working checked line by line), the tutor chat, "Report a mistake" as a bottom sheet, and study notes restyled to the design, with the AI notice placement from E-014. Page styles in their own CSS file. Done: a session top bar (leave, concept, stage, progress), the hint ladder's next rung as the hint button with its cost, outcome-tinted feedback with a per-line working list (verdicts now carried on the feedback view), tutor chat bubbles with suggestion buttons, one `ReportSheet` dialog (bottom sheet on phones, focus managed, Escape closes) for both question and content reports, and study notes with icon actions and one pinned primary action. No source or status chips until E-006's data reaches the session view.

### V-004
Me and the admin review queue: `/settings` becomes "Me" (progress per course and settings); `/admin` becomes a desktop review queue over question reports, content reports and flags, with the existing decisions. Page styles in their own CSS file. Done: Me shows the session's name and email, the existing streak, progress per course and enrolled modules ("Not started" until E-004), an admin-only review-queue row with the real open count, and the existing settings as rows. /admin is a three-column queue (question reports, content reports, flagged questions, fact checks, retired questions) with selection in the URL, the existing decisions, and a reserved, empty answer-evidence area for E-006 to E-008. /review uses the button system.

### V-005
Past paper screen: extracted questions with answer status, check-the-split, sharing switch. Built by a frontend agent after E-005 merges, to the reference screen in `docs/design/semester-redesign/` and the rules in `13_FRONTEND_REDESIGN.md`. Done: Styled the draft and confirmed past-paper screens, added filtering by real key status, and verified splitting, confirmation, practice and private access. The E-010 consent toggle is available on the past-paper screen.

### V-006
Assignment screen: Guided and Help modes. Built by a frontend agent after E-013 merges, to the reference screen in `docs/design/semester-redesign/` and the rules in `13_FRONTEND_REDESIGN.md`. Done: Styled the private assignment review and study screens with Guided and Help controls, real pending and error states, and assisted practice feedback.

### V-007
Exams hub: exam dates, readiness and mock entry. Built by a frontend agent after E-020 merges, to the reference screen in `docs/design/semester-redesign/` and the rules in `13_FRONTEND_REDESIGN.md`. Done: Added the Exams hub with upcoming and past confirmed dates, manual entry, and private timetable suggestions that require confirmation. Mock entry follows E-015.

### V-008
Mock CBT screen: timer, options, flags and question grid. Built by a frontend agent after E-015 merges, to the reference screen in `docs/design/semester-redesign/` and the rules in `13_FRONTEND_REDESIGN.md`. Done: Built the Exams entry, mock start and focused CBT with a deadline timer, saved answers, flags, question navigation, and submission.

### V-009
Mock results screen: score, readiness by topic and plan. Built by a frontend agent after E-015 merges, to the reference screen in `docs/design/semester-redesign/` and the rules in `13_FRONTEND_REDESIGN.md`. Done: Built results from saved scores, topic readiness, a study plan, and review for missed or unanswered questions the learner can still access.

### V-010
Reviewer evidence view in the admin review queue. Built by a frontend agent after E-008 merges, to the reference screen in `docs/design/semester-redesign/` and the rules in `13_FRONTEND_REDESIGN.md`. Done: Added a scoped reviewer queue alongside answer evidence and decisions, with direct evidence links from admin reports and responsive layouts.

### V-011
Today "Start here" by exam priority, and the course page's most-tested list and readiness. Built by a frontend agent after E-011 merges, to the reference screen in `docs/design/semester-redesign/` and the rules in `13_FRONTEND_REDESIGN.md`. Done: Presented the real Today exam-priority pick, confirmed-paper topics and the mastery breakdown near the course title. Both study actions open the selected concept.

## Phase 4 — Scout: focused implementation support

### H-006
Generate unit tests for domain utilities.

### H-007
Add schema validation tests.

### H-008
Implement isolated UI polish tickets. Done for the Phase 3e screens: one app stylesheet section with shared components, skip link and breadcrumbs, text-plus-symbol-plus-tint mastery badges, contrast-safe muted text, 44px targets, labelled controls, mobile layout at 390px with no horizontal scroll, and a print stylesheet that leaves only the notes.

### H-009
Write migrations/data fixtures and the curriculum seed loader.

### H-010
Add telemetry fields.

### H-011
Run repository-wide static checks and summarize failures.

Completed for PR #1 on 19 October 2026. Workspace typecheck and lint results are recorded in `PR_VALIDATION_2026-10-19.json`; the audit report links the evidence and remaining release gates.

The Scout may fix isolated issues only when:
- file scope is clear
- behavior is specified
- no architecture decision is required

---

## Phase 5 — Architect review

### O-006
Review core learning loop.

Done 18 December 2026 with O-007: the loop's rules were attacked with tests (`packages/core/src/mastery-attack.test.ts`, 22 tests) and all held except the diagnostic cap below. The fake-mode walkthrough (Q-005) passes all 39 steps again after the fake provider learned the A-010 notes roles.

### O-007
Attack mastery logic.

Done 18 December 2026. Held: repeated variant groups never reach PROFICIENT; PROFICIENT needs a correct, unhinted transfer; "I don't know" counts as incorrect; proposed, disputed and unkeyed keys never change mastery and are never served; MASTERED needs 7 days (7×24 hours, not calendar days); reviews at 7, 21, 60 days; recovery after REGRESSED only returns to PROFICIENT; every change writes a mastery event; flashcards and unverified study-pack questions never count. Broken and fixed: a diagnostic could award PROFICIENT, MASTERED or recovery when a correct transfer (for example from a mock) was already on record; diagnostic evaluation is now capped at DEVELOPING (`cap_at_developing` in `computeMastery`, `packages/learning/src/diagnostic-cap.test.ts`). Open for the owner: diagnostic answers still count as evidence at the next step, so prior transfer plus diagnostic answers can reach PROFICIENT right after the diagnostic; the existing acceptance test treats this as intended.

### O-008
Attack grading reliability.

Done 18 December 2026. Fixed: zero-width characters, fullwidth letters and digits and the Unicode minus no longer make a right exact answer wrong; an Evaluator reply that marks one criterion both met and not met no longer awards credit (the criterion escalates, then counts as ungraded). Held: Cyrillic lookalikes, 1e3 and +2.0, rejected 1/2, 0x2 and Infinity, unit mismatches, multiple-choice letter vs option text, empty and over-long answers, replies claiming full marks without verdicts, extra keys. Open for the owner: the default absolute tolerance (1e-9) accepts 0 for very small expected values such as 6.63e-34; "1,000" is marked wrong against 1000 because the comma is ambiguous.

### O-009
Attack prompt-injection and answer-leakage risks.

Done 18 December 2026. Fixed: runs of five or more `<` left a live fence marker (fence and the photo-of-working cleaner); the hint and tutor leak check missed answers disguised with zero-width or fullwidth characters and missed a named multiple-choice letter ("the answer is (B)"); a study-pack question whose prompt contains its own source quote is now dropped in code. Tested: fence markers and "ignore previous instructions" in an upload stay fenced and neutralised for flashcards and study packs; "How we checked this" never carries the answer; grades are computed in code, so an injected reply cannot award credit.

### O-010
Review UX against learning principles.

Done 18 December 2026. Fixed: flashcards ask for recall before showing the answer and label the rating question; Today rows stay readable at 320px; a 0% readiness reads "Start building readiness for MTH101"; a finished study pack points to the flashcards and its steps list is named correctly; no-cards-due shows the next due date; the session summary date is in words. Recommended, not done (owner decisions): explain why an answer is wrong in "Not quite" feedback; merge the two report buttons in feedback; a calmer colour for the full-solution warning; better module-map concept blurbs; "0 of 1 used" and "No hints used yet" say the same thing; move focus to the flashcard answer when shown.

### O-011
Approve or reject MVP readiness.

Evidence as of 18 December 2026: typecheck, lint and every package's tests pass; the Q-005 walkthrough passes 39 of 39 steps with no axe findings (`docs/E2E_VALIDATION_2026-12-18.json`; one earlier run caught a momentary missing `<title>` mid-update in dev mode, which two reruns did not repeat) and the Phase 9 walk passes at 390px and 320px; O-006 to O-010 are done with the findings above. Still open before a go: Q-001 real model ids, Q-002 real-model prompt run, Q-004 and C-001 human key and rubric review, G-009 and E-016 human benchmark review, no real-phone install of the PWA, and the owner questions listed under O-007, O-008 and O-010. The decision is the owner's.

---

## Phase 6 — Beta features

Only after MVP passes:

1. additional seeded topics
2. sandboxed code execution for student-submitted code (generated-question verification moved to G-010; student code moved to T-003)
3. generated questions for domains beyond the first enabled ones (see G-009)
4. spaced repetition screens (the scheduling itself is G-012)
5. document ingestion and syllabus mapping (upload and retrieval moved to T-005)
6. knowledge graph
7. exam mode
8. project mode
9. multi-provider model routing
10. research agent

---

## Phase 7 — Tutorio Shell (personal SWE tutor)

Decision D-38 in `02_SYSTEM_ARCHITECTURE.md`. Code in `apps/shell` (Cargo workspace). Two builders in parallel with no shared files: engine side X-002..X-005, agent side X-006..X-008; X-001 is the shared contract.

### X-001
Shared types for `apps/shell` (`crates/contracts`): courses, exercises, exams, verification records, rubric judgements, mastery, next action, events, agent driver and solver traits, UI bridge. Additive changes only.

### X-002
Rust port of the mastery rules and next-action policy from `packages/core` (states, review intervals 7/21/60 days, transfer before PROFICIENT, independent correct answer after 7 days for MASTERED), and grade-from-rubric. Pure functions with tests.

### X-003
Append-only event log in SQLite, derived state rebuilt from it, and the `LearnerView` read API for the TUI.

### X-004
Structure checks, the allowlisted test runner (temp dir, timeout, cleared env, output cap, bubblewrap where installed), and the reference-passes / starter-fails / independent-solve checks.

### X-005
Streamable-HTTP MCP server on 127.0.0.1 with a bearer token, exposing the tutor tools only; generating tools verify before saving.

### X-006
Agent Client Protocol client written from scratch (JSON-RPC 2.0 over stdio) for Codex, OpenCode and Gemini, implementing `AgentDriver` and `Solver`.

### X-007
Claude Code CLI driver over stream-json with only the tutor MCP tools, the learner's own sign-in, and a tool-less `Solver`.

### X-008
ratatui app: pick an agent, request a course, read lessons, open exercise workspaces, submit, see progress; a demo driver that needs no CLI.

### X-009
Review both halves against D-38; end-to-end run with a real agent: course, lesson, verified exercise, graded attempt, mastery persists across restarts. Done 18 December 2026: `cargo test --workspace` passes (205 tests) and clippy is clean; the full flow test (course, lesson, verified exercise, graded attempt) now restarts the tool server over the same data dir and checks mastery, attempts and next action persist; pending submissions are events in the log (`SubmissionMade`, cleared by `AttemptGraded`) and survive a restart; the bubblewrap path is tested (sandbox used, no network, `/usr` read-only, work dir writable; run as root only). Since 20 December 2026 the Demo agent is an MCP client of the real tool server (data in `<data dir>/demo`), with canned Python exercises verified like any other (the independent solve is recorded as a same-family fallback by a scripted Demo solver). Driven in a terminal, the course, its Developing mastery, evidence and next step survive a restart. A note no longer splits the agent's streamed text, and the "Submitting..." footer clears when the result arrives. Open: real-CLI runs (Claude, Codex, OpenCode, Gemini) need signed-in CLIs; ACP was written without the spec reachable, so permission `kind` for MCP tools and the auth flow need checking against real agents; ACP agents need their own read-only or sandbox settings, since some run built-in reads without a permission request; bubblewrap without root is untested.

---

## Phase 8 — Agentic interface (web and Dev Mode)

Decision D-39 in `02_SYSTEM_ARCHITECTURE.md`. Order: A-001 (the event contract) and A-002 (the component package) first, in parallel; then the web track (A-003 to A-011) and the Dev Mode track (A-012 to A-015) in parallel, with no shared files between the two. A-006 to A-008 own `packages/ai` config and the credit ledger, so no other task edits them. A-016 closes the phase.

### A-001
Run event contract: one `RunEvent` type shared by web and Dev Mode (run id, parent id for nested steps, kind, stage, state `pending`/`running`/`succeeded`/`failed`, counts, started and finished times, and for Dev Mode only the tool name and arguments). Web: a `job_event` table (append-only, counts only, no content, user-scoped like `job`) written by each generation and verification stage, and an owner-only SSE route `/api/jobs/[id]/events` that sends the latest rows on connect and then follows new ones. Pages read the latest rows on load, so a refresh with no JS still shows the right step.

### A-002
`packages/agent-ui`: the Agent Elements source (`@21st-sdk/react` 0.2.3, MIT, licence kept) copied into a workspace package with Tutorio's theme mapped onto its `--an-*` variables, light and dark. Fix the gaps found when rendering it: the root never becomes a flex column (its utilities only match inside `.an-root`); a failed tool call and a non-zero exit look like successes; nested sub-agent rows print the raw part type; custom renderers only fire for the `user-tools` server. Add an approval card and plain-language step rows. No dependency on the 21st relay (`createAgentChat` is not used). Tests cover every tool state in both themes.

### A-003
Paste on the web: the materials and course-start inputs accept pasted pictures and pasted outlines. Pictures go through the existing upload path without the file picker. Outlines keep the rich text's heading levels and become course structure as a visible step. The server checks the real file type, caps the size and strips photo metadata; frontend checks are not trusted.

### A-004
Thinking level: a per-student setting (Low, Auto, High; default Auto) passed to the learning service with each job. The gateway config gains, per tier, a cost-effective order (Low), a balanced order (Auto) and a capable order (High), drawn only from targets that passed the D-7 benchmark. The `verifier` tier and grading ignore the level. Config load fails if the verifier could share a model family with the question writer on any level.

### A-005
Complexity routing: the planner labels each task `light`, `normal` or `hard`; code maps the label to a tier (`fast`, `standard`, `reasoning`); the planner and the notes editor start on `reasoning`. A label outside the three values is treated as `normal`. Update `03_AI_ORCHESTRATION.md` with the routing table.

### A-006
Hard per-reply caps: `maxOutputTokens` becomes required on every gateway target; each role gets its own output ceiling and input limit; each call asks for the smallest of the role ceiling, the target limit and the job's remaining budget, so the check in `packages/learning/src/env.ts` can no longer be overshot by the last call. Inputs over the role limit are trimmed before sending, never sent whole.

### A-007
Credit ledger: a `credit_event` table (user, job, kind `hold`/`charge`/`release`, credits, time). Credits are tokens weighted by tier (`fast` 1×, `standard` 4×, `reasoning` 12×; the weights live in config until real prices are set). Rolling windows of 600 credits per 5 hours, 1,500 per 24 hours and 7,500 per 7 days, all three checked. A read API returns each window's remaining credits and when the next credits free up.

### A-008
Hold, charge and release: each job kind gets a credit estimate (set from the generation benchmark's token counts); a job holds its estimate at start, is charged what it used when it ends, and releases the rest. A job that does not fit is refused before it starts with the shortfall and the time credits free up, on the "Limited" screen from `10_SCREEN_PLAN.md`. When a job's budget runs low it steps down from `reasoning` to `standard`, then stops cleanly and keeps what is finished. Verification is never stepped down.

### A-009
Provider exhaustion: quota and billing errors are told apart from ordinary failures. When every target of a tier is exhausted, the job runner pauses new and running jobs instead of spending attempts, keeps them queued, and resumes when a target recovers. Students see that new questions cannot be made right now and that their progress is saved; practice on existing questions keeps working. Document the provider dashboard spending alerts in `MODEL_SELECTION_RUNBOOK.md`.

### A-010
Notes sub-agents: the planner writes the outline (headings, terms, notation, the concept each section covers); up to three section writers run in parallel on the `standard` tier, each with its outline slice and materials; one editor pass on `reasoning` merges, removes repetition, checks every term against the outline and runs the existing note checks. Writers share the job's credit hold. Each writer is a nested step in the run events.

### A-011
Web run surfaces with `packages/agent-ui`: the course-building screen as plain-language steps (replacing the wait screen), "Ask the tutor" as a sheet with at most one step row per answer, the thinking-level control in Me, the credits view, and the admin-only raw trace in the review queue. Phone first at 390px, no horizontal scroll at 320px, accessibility as in `13_FRONTEND_REDESIGN.md`.

### A-012
Dev Mode run events: a normaliser in `apps/desktop/src-tauri` that reads the agent stream (Claude Code stream-json) and the authoring MCP server's calls (for every CLI: Dev Mode starts Codex with `codex exec` and OpenCode with `opencode run --format json`, not over ACP; the ACP client crate is used only by the Shell), emits one `tutorio:run-event` per step, nests checker calls under their sub-agent, and appends each event to a SQLite run log so a reopened run replays its trace.

### A-013
Dev Mode Run pane: a React island built with Vite into `apps/desktop/ui`, mounting `packages/agent-ui` with the full trace; the rest of the UI stays vanilla JS. The approval card comes from `council_pending` and resolves through `council_action`; publish stays disabled until the blind solve matches. The input bar steers the lead mid-run where the CLI accepts follow-up input and is disabled where it does not.

### A-014
Dev Mode paste: pasted pictures go through `upload_study_images`; pasted outlines become the course's study topics as a visible step. The same type, size and metadata checks as uploads.

### A-015
Dev Mode thinking level and run limits: Low, Auto and High map to each supported CLI's own model and effort settings (checked against each CLI's current options when built). Every run has a maximum number of turns, a time limit and a cap on each tool output's size. No credits.

### A-016
Review against D-39: verification is never downgraded on any level; no web event carries content; credit windows hold under concurrent jobs; a provider running out pauses rather than fails jobs; end-to-end runs on the web (paste an outline, build a course, write notes with sub-agents) and in Dev Mode (a lead and a checker with a live trace and an approval).

---

## Phase 9 — Class drops

Decisions D-40 and D-41 in `02_SYSTEM_ARCHITECTURE.md`. A student drops pictures and pasted notes from one class into a module; Tutorio understands them and teaches structured topics from them, interactively or as generated notes. Order: CD-001, then CD-002; CD-003 and CD-004 in parallel; CD-005; then CD-006 and CD-007 in parallel; CD-008 after CD-004 and CD-005; CD-009 closes the phase.

### CD-001
Keep exact text transcription but stop replacing diagrams with a one-line note. `TranscriptSchema` gains a `figures` array (kind `tree`/`graph`/`flowchart`/`table`/`code`/`circuit`/`other`, description, structured form that may be empty, confidence 0 to 1). Each figure becomes its own chunk. `material_chunk` gets an `origin` column (`text`, `transcribed`, `ai_described`) through a migration. Search and grounding return the origin, and notes that cite an `ai_described` passage say "described by AI". A per-upload "Re-read this file" action (service function plus server action) re-reads a picture or scan, charged to the same daily upload quota; there is no bulk backfill. Tests use the fake provider. Decision D-41.

Done: figures are kept as separate `ai_described` passages after the transcript (at most 12 per file, empty ones dropped), a picture that is only a diagram is read rather than refused, typed code stays in `text`, and search hits and citations carry the origin (citations omit it for page text, so stored notes and fingerprints are unchanged). `rereadMaterial` swaps the passages in one transaction after the new reading succeeds, charges the daily quota, maps the new passages like a first upload, and refuses kinds that have ready-handlers (they are not idempotent). Migration 0039 marks passages of existing AI-read uploads `transcribed`.

### CD-002
`class_drop` table (id, user, module, title, taught on, status, created at). `material_upload` gains nullable `drop_id` and `drop_position`. Pasted text (for example from Granola) is stored as an upload of kind `notes`, not parsed as an outline. Identical pictures are skipped by content hash within one student and module.

Done: migration 0040 adds `class_drop` and `material_upload.drop_id`, `drop_position` and `content_hash`. The materials service has `createDrop`, `addToDrop`, `listDrops`, `getDrop` and `deleteDrop`; a drop holds at most 30 files, pasted text is a `text/plain` notes upload read without a model or the outline parser, and an `onDropReady` hook fires once per change to ready (the status change is a conditional update, so concurrent adds cannot both fire it). A picture already in the same drop is returned as is; one already in another drop of the student's module is added again as a copy of the earlier reading (own stored file, own passages, page ranges and concept links), with no model call and no quota charge, so every drop holds all of its pictures. Pasted text and pictures count against the daily upload quota.

### CD-003
A sheet on the module page (`/semester/[moduleId]`): many pictures (drop, paste or pick), pasted text, title and date. Inside a drop, rich text defaults to notes. Reuses the existing server checks (sniffed type, size cap, metadata strip). Phone first at 390px, no horizontal scroll at 320px, accessibility per `13`.

Done: the module page has an "Add a class" sheet (title, date taught, pictures by picking, dropping or pasting, and pasted notes kept as plain text) and a classes list with title, date, file count, Processing or Ready, and delete with confirmation. The class is created first and its files are sent one at a time, each with its own status and a retry against the same class. Server checks are the ones uploads use (empty, size, pasted bytes sniffed); the service re-checks. Adding to a class is serialised on the class row, so places stay distinct and the 30-file cap holds under concurrent adds.

### CD-004
When every upload of a drop is ready, a background job (existing job runner and credit hold) maps passages to module concepts with the existing mapping. Code works out what is covered (enough passages), assumed (prerequisites of covered concepts that are not in the drop and where the student's mastery is below developing) and unmatched. One cheap model call clusters unmatched passages into candidate extra topics; code checks that each cites passages and enforces a hard cap. Drop summary page. Job events carry counts only (D-19).

Done: the class page `/semester/[moduleId]/drops/[dropId]` (owner only) shows the class's files, what it covered, what is worth revising first, and the extra topics with Accept and Dismiss; before the analysis finishes it says "Not analysed yet". Each class in the list links to it. A class with no files, or only failed files, shows "Needs files" instead of "Processing". Class files no longer appear in the module's "Your materials" list (their passages are still searched and still ground notes).

### CD-005
Accepting an extra topic creates a concept visible only to that student, linked to shared concepts through `cross_concept_prerequisite`. The shared map is untouched (E-010, D-40). Questions are written lazily through the normal verification and are practice-only until verified. A daily cap applies. First read how `module_course`, curriculum and concept fit together, and report if a private concept cannot sit beside the shared map cleanly.

Done: accepting a topic makes a private concept in the student's own overlay curriculum and course (migration 0042), linked to the covered shared concepts through `overlay_concept_prerequisite`; the shared map, course lists, admin counts and the key review queue never see it. Five accepts a day, and the cap message shows under the topic. An accepted topic reads "Added to your topics" and has "Study this topic", which starts a session on it, or shows the same generating screen as a course concept while its questions are written. The module page lists the student's extra topics with a Study button, and hides the list when there are none. Questions are practice-only until verified.

### CD-006
Code builds a queue: weak assumed prerequisites first, covered concepts in prerequisite order, then accepted extra topics. The next-action policy (D-5) takes the drop queue, sessions still target one concept, and the drop page shows progress.

Done: `buildDropQueue` (pure, in `packages/learning/src/drops/queue.ts`) orders a class's study queue from recorded facts: assumed concepts still below developing first, then covered concepts, each group in prerequisite order with input order as the tie-break (a cycle falls back to input order, so every concept appears once), then accepted extra topics in the order accepted. An item is done at PROFICIENT or MASTERED, the same bar the next-action policy uses to move on. `getDropQueue(userId, dropId)` (owner only) reads the facts and returns the queue and its first not-done item; no model is asked (D-5). The class page has a "Learn this class" section with each item's reason ("Revise first", "Covered in class", "Extra topic"), a done tick, an "n of m done" status and one primary Start button, which studies only the next item (a module session for a shared concept, an overlay session for an extra topic). Decision: the Today page offers "Continue your <title> class" (the newest ready class that still has something to learn, `getNextDropStep`) only when nothing else claims the Start here card; it ranks below a due review, a prerequisite offer, the stored course recommendation and an open session, and it links to the class page instead of changing `recommendNextAction`, so the course policy and its tests are untouched.

### CD-007
The A-010 notes pipeline, scoped to the drop's concepts and passages. Citations read like "Tue 3 Dec class, picture 4"; figures are labelled "described by AI"; tutor additions go in a "Not in your class material" section; note checks reject drafts that break these rules.

Done: the class page has a "Class notes" section (disabled with a reason until the class is analysed). "Make class notes" queues the `drop.notes` job and watches it; finished notes show "View class notes" and, when the class changed since, "Your class changed — make notes again". The notes page (`/semester/<module>/drops/<class>/notes`, owner only, another student's class is "not found") reuses the module sheet markup with citations such as "Tue 3 Nov class, picture 4", the AI notice, print and a Markdown download (`notes.md`). The "Not in your class material" section is set apart with the accent wash and says it was added by the tutor.

### CD-008
"Add my own course": institution, code, title, level and semester. The module is owned by, and private to, the student (owner column and catalogue picker change). Extend-the-map mode: each drop adds concepts, and code checks for cycles and duplicates; the 6-concept minimum does not apply to growing a custom module. Record the decision in `02_SYSTEM_ARCHITECTURE.md`.

Done: My semester has an "Add my own course" form (school, code, title, level 100 to 600, semester, optional units) that creates the course and opens its page; refusals (a bad field, a duplicate code, the daily limit of 3) show as one friendly sentence. Own courses are listed under "Your own courses" with a "Your course" label. A custom course page offers "Delete this course" after a confirmation, shows "Add a class to build this course's topics" while it is empty, and every web read of a module goes through the owner-aware `getModuleForUser`, so another student's course id is not-found.

### CD-009
Privacy (drops are private, no content in job events), injection (pasted text is fenced), cost per drop, and a Playwright run with the fake provider: paste 5 screenshots and a Granola note, analyse, use both learning modes, on a seeded module and a custom one, with phone screenshots.

Review (part A, done): every repo read of a drop, its analysis, topics, overlay concepts, class notes and custom modules filters by the student's id (the one deliberately shared read is `listPrerequisitesOf`, which reads the shared concept map). Job events for `drop.analyse`, `drop.notes` and growth carry stage names and counts only (`assertCountsOnly` on write); the growth call runs inside `drop.analyse` and emits nothing of its own. Every prompt that includes student material (transcribe, `drop.cluster`, growth planner, class notes planner, writer and editor) wraps it in `fence()` and carries the data rule in its system prompt. Tests added: a pasted "ignore all previous instructions" note that also tries to close its own fence stays inside one `<<<DATA>>>` block and never reaches a system prompt, for the cluster call, the three class-notes calls and the growth planner; growth events and results carry no class text.

Cost of a typical drop (10 pictures and 1 pasted note). Credits = ceil(tokens / 1000 x weight), weights from A-007 (`fast` 1, `standard` 4, `reasoning` 12). Token counts are assumed typical sizes, not measurements (the fake provider reports none); "cap" is the most one call can cost: (role input cap + output cap) x weight.

| Step | Calls | Tier | Typical tokens per call | Typical credits | Cap per call |
|---|---|---|---|---|---|
| Transcribe a picture (`material.transcribe`) | 10 | fast | 2,800 | 30 | 40 |
| Pasted note | 0 | none | none | 0 | none |
| Map passages to concepts (`material.map`, 12 passages per call, about 46 passages) | 4 | fast | 4,600 | 20 | 36 |
| Cluster unmatched passages (`drop.cluster`, one call per analysis) | 1 | fast | 3,300 | 4 | 14 |
| Growth, custom module only (`module.planner`, at most 2 calls) | 1 | reasoning | 6,500 | 78 | 336 |
| Re-map after growth, custom module only | 4 | fast | 4,600 | 20 | 36 |
| Class notes: planner (`notes.planner`) | 1 | reasoning | 3,400 | 41 | 162 |
| Class notes: section writers (`notes.writer`, about 4 sections) | 4 | standard | 3,300 | 53 | 56 |
| Class notes: editor (`notes.editor`) | 1 | reasoning | 8,500 | 102 | 360 |

Totals: a shared-module drop costs about 54 credits to read and analyse and about 196 more for class notes (250 together). A custom-module drop adds about 98 for growth and re-mapping (roughly 150 to analyse, 350 with notes).

Holds taken at start (`JOB_CREDIT_ESTIMATE`): `drop.analyse` 40, `module.map_chunks` 60, `drop.notes` 120. A job is charged what it really used, so these only decide how much room a student needs to start. Two are below the typical figures above: `drop.notes` (120 held, about 196 typical) and `drop.analyse` on a custom module (40 held, growth alone about 78). Both fit under the smallest window (600), so nothing is refused wrongly; raise them to roughly 200 and 80 once real token counts exist (Q-002).

Browser run (part B, done): `cd apps/web && bun e2e/class-drops.ts` starts a one-off `next dev` with an in-process PGlite database and the fake provider, and walks 15 steps on a phone viewport (390x844): sign up, enrol, add a class with five pictures and pasted Granola-style notes, see it read and analysed, accept an extra topic, start "Learn this class", make and open class notes, then add a custom course whose first class builds the map (2 topics) and whose second class grows it (4 topics). Result: passed, 0 console errors, 0 serious or critical axe findings, the class page and the Add a class sheet fit at 320px. Evidence: `docs/E2E_VALIDATION_2026-12-09.json` and 13 screenshots in `docs/e2e-2026-12-09/`. Bugs the run found and fixed: a class added to a catalogue module with no map now queues the map build (a student's own module still grows only from its classes); the Add a class sheet on an empty custom course unmounted mid-upload, so it now lives in one place; a custom course page no longer shows the catalogue "Topics" outline (always empty) or the shared "Build the course map" button, and its topics show in the course map. Not covered: real models, real handwriting, and a person judging the screens.

---

## Phase 9 — Chat-first Dev Mode

Decision D-44 in `02_SYSTEM_ARCHITECTURE.md` (written by K-001). Dev Mode only; the web app is unchanged. Dev Mode opens on a chat with the learner's study agent (their own agent CLI). The agent talks in a chat column and opens the current work in a canvas beside it (a sheet over the chat in a narrow window), with a goal header pinned above. The agent acts only through Tutorio's own MCP tools; any tool that changes study data leaves a prefilled card, and nothing is saved until the learner confirms. Code grades and computes mastery as before. Approved look: spike variant C on the unmerged branch `spike/chat-first-look` (visual reference only; the UI is rewritten). Order: K-001, K-002 and K-008 first; K-003 and K-004 after K-002; K-005 after K-004; K-006 and K-007 after K-005; K-010 fixes the 0.5.7 crashes; K-009 closes the phase. Checks for every task: `cargo test` in `apps/desktop/src-tauri`, and the chat bundle's `bun test`, typecheck and lint.

### K-001
D-44 for Dev Mode: chat-first home, tools only through Tutorio's MCP server, confirm before any data change, one prompt per run carrying course state and recent turns, no credits, existing run limits and thinking level. Fix the README and A-012 wording that says Codex and OpenCode connect over ACP (Dev Mode runs `codex exec` and `opencode run`). Done when the decision and the corrected docs are merged.

### K-002
Chat home: the learner messages the study agent and gets a reply from the chosen CLI. Each message starts one run whose prompt carries the course state and the last turns, trimmed to a set size. Conversations and messages are stored locally and survive a restart. With no CLI installed or signed in, the chat says what to fix. Built as a React bundle on `@tutorio/agent-ui`, embedded like the Run pane within the app's content policy. Tests: stored conversation survives reopening the database (fake CLI); prompt trimming; bundle component tests.

### K-003
Plain-language steps: every Tutorio tool call in a chat run shows as a step row in the thread ("Read your course · STA111"), for every supported CLI, since the app sees its own tool calls. The full trace stays in the Run pane. Tests: a fake run's tool calls become the expected step rows.

### K-004
Setup card: a study-tool MCP mode with read tools (course, goal, readiness) and a propose-setup tool. Proposing records a pending card and changes nothing. The canvas shows the card prefilled with exam date and target percent (with where each came from), self-rated preparedness 1–5 and hours per week (new defaulted study fields; existing courses load unchanged). The grade is derived from the percent on the UNILAG scale and never stored. Confirm saves; dismiss changes nothing. A goal header shows course, days left and readiness against target. Tests: propose/confirm/dismiss with a fake CLI; grade from percent.

### K-005
Diagnostic in the canvas: confirming can start the course diagnostic; the learner answers in the canvas, marked by code; feedback shows what went wrong and why; the agent comments in the chat and never states an unsubmitted answer. Tests: proposal then confirm starts the diagnostic; commentary leak guard.

### K-006
Readiness and week plan: after the diagnostic the canvas shows measured readiness against self-rating and target ("You're at 48%, 22 points short"), mastery per topic, and a week plan computed in code from topic weakness and weight, days left and hours per week. The agent narrates the plan and does not compute it. Tests: week-plan allocation stays within hours per week and favours weak, heavy topics.

### K-007
Practice and mock from the chat: the agent can propose today's session, practice on a topic, or a mock; on confirm the work opens in the canvas through the existing study actions. Tests: each proposal kind runs only on confirm.

### K-008
Chat as home view: Dev Mode opens on the chat; the course tabs, Council and Today stay reachable from the sidebar; runs from the chat use the existing run limits and thinking level. Tests: home view and navigation in the bundle or shell tests.

### K-010
Stability fixes for 0.5.7 (released as 0.5.8). Save setup and Plan roadmap crashed the app: a command future of over 1 MB was built on the main thread. Fix: box agent work in the run-step wrappers and in `study_action`, and test every command future against a 16 KB budget. On macOS 12 the chat went blank after the first reply: WebKit before Safari 16.4 rejects GFM's lookbehind regex, and there was no error boundary. Fix: markdown without the autolink step on such engines, polyfills for Safari 15, Safari 15 build targets, an error boundary with Reload chat that logs to the run log, and Stop plus a 180 s timeout for a reply that never comes. Tests: the future-size budget; the card fuzz and never-blank bundle tests; the journey on emulated Safari 15, sending twice, Stop and the error boundary. Done when the release smoke test in `QA_CHECKLIST.md` passes on macOS 12 Intel with no new crash reports.

### K-009
Phase review against D-44: the headless preview (fake Tauri bridge) walks the full journey (chat, confirm setup, answer the diagnostic, see the plan); an independent judge scores screenshots of the real build at 48/60 or better, narrow and wide, light and dark; one manual run with a real CLI is recorded.

---

## Phase 9 — Pilot readiness (Tier 1)

Goal: the web app is ready for a 20 to 30 student UNILAG pilot. Two tracks run in parallel with no shared files. The **learning track** (P-005, P-006) owns `packages/db` schema and migrations, `packages/learning/src/materials` and the new flashcard screens. The **surfaces track** (P-001 to P-004) owns `packages/core` readiness rules, the Today/dashboard screen, the PWA files and the verified-answer UI; it adds no migrations. P-007 merges both tracks and closes the phase.

### P-001
Exam readiness score: a pure rule in `packages/core` that gives each module with a confirmed `module_exam` a readiness percentage from concept mastery (DEVELOPING, PROFICIENT, MASTERED weighted), past-paper topic coverage and days left, plus the one concept that would raise it most. Shown on Today and the course page as "You're 62% ready for MTH101". Only verified evidence counts. Tests cover no exam, exam passed, and no mastery yet.

### P-002
Make checking visible: every scored question shows its answer status (verified, proposed, disputed, unkeyed) as a badge, and a "How we checked this" sheet lists the checks it passed (structural rules, recomputed answer or sandbox run, independent solve, mark scheme) without revealing the answer before grading. Uses the existing E-006 status and evidence; no new tables.

### P-003
Phone install and offline notes: a web app manifest, icons and a service worker so students can install Tutorio on Android and iOS. Saved study notes and the app shell open offline; anything that needs the server shows a clear offline state. No authenticated API response is cached except the student's own notes, and caches are cleared on sign-out.

### P-004
In-app reminders: Today shows what is due now (spaced reviews, exam countdown under 14 days, a streak at risk) computed from existing data, with dismiss stored on the device. Web push is out of scope until a push key is provisioned.

### P-005
Flashcards with spaced repetition: a `flashcard` and `flashcard_review` table (user-scoped, migration in `packages/db`), cards made from study notes and course materials by the `fast` tier, grounded in the source with a citation, and scheduled by a rule in `packages/core` (again, hard, good, easy). Flashcards never change concept mastery; they are practice only. A deck screen per course and a review screen, phone first at 390px.

### P-006
One-tap study pack: after an upload is processed, one action builds notes, a short quiz and a flashcard deck from it as one background job with visible steps (A-001 run events) and a credit hold (A-008). Unverified questions are labelled and practice-only until background checking verifies them. Target: first usable output within about 60 seconds on the fake provider path.

Built 18 December 2026 (P-001 to P-006). As built: readiness weights come from the blueprint `weight` (which already blends past-paper mark share), and days left only gate the score (`no_exam`, `exam_passed`, `ready`), never change it. A hand-written question with no key status shows as verified ("Written by the course author"), matching `keyCountsForMastery`. Flashcards read at most about 36,000 characters of an upload. A study pack for a course upload makes flashcards only (course notes stay locked until DEVELOPING and extracted questions need a module); a module upload gets notes, quiz and flashcards. Open: no browser check at 390px or 320px, no install test on a real phone.

### P-007
Phase 9 review: merge both tracks, wire due flashcards into P-004 reminders, run typecheck, lint, the full test suite and a browser walkthrough at 390px, and record results.

Done 18 December 2026. Due flashcards are a Today reminder that opens the busiest deck. Typecheck and lint pass everywhere; tests pass in every package except 26 in `packages/learning`, the same 26 that fail on a7d4077 (sandbox wheels from a blocked CDN, and the prompt check's verifier-family rule). A fake-mode browser walk at 390px and 320px covered sign-up, enrolment, an exam date, a PDF upload, the course map, readiness, a study pack (notes, 1 quiz question, 2 flashcards), deck and review, Today reminders, "How we checked this" and the offline page: every step passed, no horizontal scroll, no page errors. Screenshots are in `docs/e2e-2026-12-18-phase9/`. Fixed during the walk: flashcard and study-pack jobs now start at once instead of waiting for the cron; the study-pack button's spoken name contains its visible text; the module header wraps at phone width; reminder dismiss sits inside its card; step counts read in the singular for one. Open: the Q-005 walkthrough (`bun run --cwd apps/web e2e`) stops at step 27 waiting for "Key ideas" on study notes; it does the same on a7d4077, so it predates Phase 9. The PWA has not been installed on a real phone.

---


## Phase 10 — Dev Mode parity (Phase 9 and review fixes in the desktop app)

Goal: the Dev Mode desktop app (`apps/desktop`) gets the Phase 9 features and the O-006 to O-010 fixes that apply to it. Dev Mode is Rust (Tauri) with a vanilla JS UI and shares the Shell's `engine`, `store` and `contracts` crates, not the web TypeScript packages, so each rule is ported to Rust with its own tests; the web rules and tests are the reference. Dev Mode has no credits and no server, so features that only exist for the web (the PWA, service-worker caching, credit holds) are not ported: the desktop app is already installed and offline. Reminders stay in-app (no OS notifications, no new dependency). Two tracks run in parallel: the **Today track** (D-001 to D-003) owns new modules `src-tauri/src/study/readiness.rs`, `study/reminders.rs`, `study/checks.rs` and `ui/today.js`; the **cards track** (D-004, D-005) owns `study/flashcards.rs`, the new authoring tool and `ui/flashcards.js`. Each track touches `study.rs`, `main.rs`, `study.js` and `index.html` only to register its module, command and view. D-006 follows both; D-007 closes the phase.

### D-001
Exam readiness in Dev Mode: a Rust port of the P-001 rule over the course's concepts (DEVELOPING, PROFICIENT, MASTERED weighted, only counted evidence), studied-topic coverage and days to the course's exam date, plus the one concept that would raise it most. Shown on Today and the course view as "You're 62% ready for <course>". No exam date: no score. Tests mirror the web cases. Done: `study/readiness.rs` ports the rule and its cases; every topic weighs 1 (Dev Mode has no past-paper shares) and roadmap topics without a guide count as not started, so uncovered syllabus lowers the score; the score is in the course view as `readiness.exam` and on Today for the recommended course.

### D-002
Answer status in Dev Mode: every scored question shows a badge (verified: the checker's blind answer matched the key; disputed: it did not and was not yet replaced; unkeyed) and a "How we checked this" sheet listing the checks it passed (structure, blind solve by the checker named, SQL or diagram check where used) without revealing the answer before grading. Uses the existing blind-solve and disagreement data; no new table. Done: `study/checks.rs`; each question now stores the checker's blind answer (`check`, inside the study JSON). Statuses: verified, disputed (only shown if saving with a dispute is ever allowed), unkeyed (rubric and SQL items; SQL lists its dataset run), and not blind-checked (keyed items with no record: hand-written pilot items and assessments saved before this change, shown honestly rather than assumed verified). The UI never receives the key or the checker's answer.

### D-003
In-app reminders in Dev Mode: Today shows due spaced reviews, an exam countdown under 14 days, a streak at risk and due flashcards (once D-004 lands), computed from the local workspace, with dismiss stored in the workspace. Done: `study/reminders.rs` ports the web sources (one review reminder per course, since Dev Mode has no cross-course review page; one flashcard reminder opening the busiest deck; exams under 14 days; a streak derived from submitted attempts and flashcard ratings, at risk when studied yesterday but not today), command `today_reminders` (takes the device UTC offset) and `dismiss_reminder` (table `desktop_dismissed_reminders`, pruned after 30 days). Ids carry the day and count or exam date, so a dismissal lasts until the next day or until the content changes.

### D-004
Flashcards in Dev Mode: an SM-2 style schedule in Rust (same rules as `scheduleFlashcard`), cards and reviews in the local SQLite workspace, a lead authoring tool `create_flashcards` that writes cards from a study topic's notes, each card quoting the note text it comes from (cards whose quote is not in the notes are dropped). Deck and review views ask for recall before the answer, label the ratings and say when the next card is due. Done: `study/flashcards.rs` (schedule, `desktop_flashcards` and `desktop_flashcard_reviews`, quote check against the topic's saved guide), the `create_flashcards` tool, commands `flashcard_decks`, `next_flashcard`, `rate_flashcard`, and Make/Review flashcards on each saved guide. The quote check is case-sensitive after whitespace is normalised.

### D-005
Study pack in Dev Mode: one action on a study topic that runs notes, a short quiz and flashcards as one run with nested steps in the Run pane, each part verified as it is today (quiz questions blind-solved by the checker). A finished pack offers the flashcards next. Done: study action `build_study_pack` (`council/pack.rs`) runs guide, quiz and flashcards under one parent step "Study pack: <topic>", skips parts already saved (shown as "(already saved)"), and stops at the first failure naming the part while keeping what was saved. The quiz is the standard 10-question quiz (a shorter one would need its own authoring tool) and, like any quiz, needs a checker set in Council. Make study pack is on each guide and on roadmap topics without a guide.

### D-006
Port the O-006 to O-010 fixes that apply to Dev Mode, each with a test that fails first: exact answers ignore zero-width, fullwidth and Unicode-minus artefacts; contradictory checker or grader verdicts for one item are not trusted; uploaded and pasted text is fenced and long runs of angle brackets are neutralised before it reaches an agent; hints and feedback that leak the answer (including a multiple-choice letter, through zero-width or fullwidth disguises) are flagged; diagnostic evidence cannot move mastery past DEVELOPING if Dev Mode has a diagnostic. Record which items do not apply and why. Done: typed answers (exact, number and choice) ignore zero-width, fullwidth and Unicode-minus artefacts; a rubric review that marks one criterion both met and not met is rejected and the submission stays in review (checker reviews are positional, one answer per question, so they cannot contradict themselves); pasted topic and syllabus text and written submissions are fenced (`<<<SOURCE ... SOURCE>>>`, runs of three or more angle brackets spaced out); the engine's `compute_mastery_with_diagnostics` keeps diagnostic evidence from lifting a concept past DEVELOPING, used through the shared `concept_review` so the course view, readiness and reminders agree. Not applicable: answer-leak flags, because Dev Mode has no hints (the question tools reject a `hint` key) and feedback is shown only after submission. Open for the owner: a non-exam quiz can be retaken with the same questions after its feedback has explained the answers.

### D-007
Review Phase 10 and merge both tracks: `cargo test` and clippy for `apps/desktop/src-tauri`, the run-pane build, a walk of the UI through each new view, and a release build check as `desktop-release.yml` does. Done 21 December 2026: 140 desktop tests and 210 Shell tests pass; clippy has only the 10 warnings that predate Phase 10; the Run pane build reproduces the committed output; the release build succeeds. The real app was driven under a virtual display over a seeded workspace (`docs/e2e-2026-12-21-phase10/`): Today readiness and reminders, dismissing a reminder, flashcard recall, answer and rating, quiz answer-status badges and the "How we checked this" sheet, the per-guide Make flashcards, Review flashcards and Make study pack buttons, and the readiness pane. The walk found and fixed a crash: starting any study action overflowed the stack because the study pack nested three agent runs into a 3.3 MB future (now boxed, with size tests). It also fixed a readiness pane that showed 50% and 0% "readiness" side by side, and an exam reminder that mentioned past papers. Not run: a real lead and checker run with signed-in CLIs.

## Parallelization rules

Good parallelization:
- Scout researches the provider API while the Builder builds unrelated UI.
- Scout writes tests while the Builder implements an isolated service.
- Architect reviews architecture while the Scout audits repository conventions.
- Content authoring (C-001/C-002) runs alongside Phase 1–2.

Bad parallelization:
- two agents editing the same service
- Builder changing schema while the Scout builds against an unstable schema
- multiple agents independently redesigning the orchestrator

---

## Task dependency graph

```text
Architect architecture (O-001..O-005)
       |
       +--------------------+
       v                    v
Scout repository research   Content (C-001, C-002)
       |                    |
       v                    |
Builder foundation          |
       |                    |
       +----------+---------+
       |          |
       v          v
Builder AI loop   Scout tests/utilities
       |          |
       +----+-----+
            |
            v
     Architect review (O-006..O-011)
            |
            v
       MVP acceptance
            |
            v
        Beta work
```

---

## Definition of Done

A task is not done because code compiles.

It is done when:
- implementation matches the task specification
- tests exist at the appropriate level
- failure paths are handled
- telemetry is present where needed
- no unrelated changes are included
- documentation is updated
- Architect review passes for architectural/high-risk work

---

## Suggested first 10 tasks

1. Architect: validate PRD and architecture (O-001).
2. Architect: choose runtime provider, ORM, auth (O-005).
3. Architect + human: recursion curriculum seed (C-001).
4. Scout: inspect repo and produce implementation map (H-001..H-005).
5. Builder: scaffold application and auth (S-001, S-002).
6. Builder: database schema (S-003).
7. Builder: model gateway and agent invocation (S-006, S-007).
8. Builder: diagnostic → teaching → practice flow (S-008..S-010).
9. Builder: evaluation, hints, reteach, mastery loop (S-011..S-016).
10. Architect: adversarial MVP review (O-006..O-011).
