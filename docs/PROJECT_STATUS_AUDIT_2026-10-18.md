# Tutorio project status audit — 18 October 2026

**Current status, 19 October 2026:** PR #1 resolves the audited learning-flow defects, including study-note storage, starting another course, hint leak checks, due-review discovery, and error recovery. The core tutoring loop works. Human content review and the broader release gates remain open; this report is not a release approval.

The audit began on 18 October before the remediation changes. The inventory and numbered findings below preserve that baseline, with resolved items marked explicitly. Browser/runtime JSON and screenshots describe the original smoke tests; the database JSON was refreshed after applying the existing study-notes migration. Do not read historical observations as failures in the current PR.

## Remediation in PR #1

| Finding | Current disposition |
|---|---|
| Missing study-notes table (#1) | Resolved. The existing migration was applied to the configured Neon development and production branches. The refreshed database evidence passes all 26 mapped tables. |
| No second-course entry (#2) | Resolved. The dashboard links to `/courses/new` even when a student already has a course. |
| Hint answer leaks (#3) | Resolved for the identified numeric, spoken-number, and narrow-range cases. Authored hints are filtered too; ordinary wording such as “one step” remains usable. Graded reteach feedback may explain an answer. |
| Invisible fallback notes (#4) | Resolved. Fallback notes are stored and downloadable; the next ordinary request retries generation when quota permits. |
| Missing due-review discovery (#5) | Resolved for dashboard discovery. Current due concepts have explicit course IDs and a targeted session action. Dedicated review-mode sessions remain future work. |
| Disconnected reference/grounding modules (#6) | Documented as foundations, not completed product flows. Wiring them into generation and an admin review UI remains separate work. |
| Stale note evidence (#7) | Resolved. Cached notes refresh evidence on read without unnecessarily regenerating their content. |
| Unexpected-error recovery (#8) | Resolved for retryable app errors. Long-running generation still uses a synchronous request. |
| Missing ungraded-answer action (#9) | Resolved. Practice views render the permitted Continue action. |
| Input/navigation inconsistencies (#10) | Resolved for the answer limit, calendar-date validation, explicit recommendation course IDs, and the missing course-detail entry. Full course lifecycle management and additional planned screens remain separate work. |

The course-detail page now requests only its own course through `getCourseProgress`; it does not load the entire dashboard. Nested `<main>` landmarks were removed from the course and error pages. See [the final PR validation record](PR_VALIDATION_2026-10-19.json) for post-fix automated checks. This evidence does not replace human curriculum/rubric review or a new live browser traversal.

## Verification performed

| Check | Result | Scope and limitation |
|---|---|---|
| `bun run typecheck` | PASS | All six workspace packages. |
| `bun run lint` | PASS | All six workspace packages. |
| Original `bun run test` | PASS before remediation | **482 tests, 0 failures** at the original audit: core 169, AI 13, content 92, database 30, learning 154, web 24. Database-backed tests used isolated PGlite databases. Final PR checks are recorded separately above. |
| Final PR tests, 19 October | PASS | **486 tests, 0 failures:** core 169, AI 13, content 92, database 30, learning 158, web 24. Learning test files ran in separate processes with a three-minute outer limit; none timed out. |
| Final production build, 19 October | PASS, tracing warnings resolved | `bun run --filter @tutorio/web build`. The host's Node executable lookup is explicitly excluded from bundle tracing using Turbopack's runtime-path annotations. The restricted sandbox could not resolve installed Next modules; the unrestricted retry passed without the two original tracing warnings. |
| Configured database curriculum check | PASS | `bun run db:check`: recursion v0.1.0, draft, **6 concepts, 61 questions, 12 misconceptions**, exact source match. Sandbox connection failure disappeared outside the sandbox. |
| Every database table and mapped column | **PASS: 26 of 26 tables** after remediation | Read-only `SELECT ... LIMIT 0` checks. The original `study_note` failure (SQLSTATE **42P01**) was resolved by applying the existing migration; `AUDIT_DATABASE_2026-10-18.json` is the refreshed result. |
| Real AI tutoring loop | PASS | Real configured providers; isolated migrated PGlite database; synthetic student answers. Diagnostic → teaching → wrong answer → diagnosis → reteach → retry → transfer → PROFICIENT. |
| Real AI notes and export | PASS in isolated migrated DB | Notes contained a worked example; Markdown export returned 1,276 characters. The configured database schema now passes the table audit, but live notes/export were not traversed again there after remediation. |
| Real independent verifier | PASS | CleanAPIs/DeepSeek returned the correct result for a simple probe. |
| Real generated maths course | PASS for one topic | Single-digit addition: 3 concepts, 13 generation calls, 30,458 tokens; stored and started a session. Nine templates were authored and property-approved; three were independently confirmed. Examiner fallback also ran. This is a smoke test, not a general content-quality certification. |
| Real sandbox execution | PASS | Pyodide executed a Python probe. Existing tests also cover blocked host bridges, missing secrets, fresh namespaces, runaway programs, and trace visuals. |
| Production web routes | PASS for existing public routes and auth guards | Landing, sign-in and sign-up return 200. Protected pages redirect signed-out users; notes export returns 401; unknown planned routes return 404. |
| Headless Chrome | PASS for exercised scenarios | Real production build and configured Postgres; signup, course start, diagnostic, teaching, hints, pause/resume, feedback, dashboard, invalid-session handling, signout and signing back in with persisted progress. Temporary audit account deleted successfully. Desktop viewport only. |

No `TEST_DATABASE_URL` is configured. The full suite was **not rerun on a real Postgres test server**, so current concurrency evidence comes from code and PGlite tests, plus ordinary browser requests against the configured Postgres. A real provider-backed service test and a real browser/Postgres test were performed separately; they are not an exhaustive browser traversal of every possible learning branch.

## Feature inventory at the original audit, with remediation notes

Statuses mean: **Works** = wired and supported by the checks stated; **Partial** = usable implementation with a material gap; **Broken here** = fails against the current configuration; **Foundation only** = tested code that is not connected to the product; **Absent** = no implemented user flow.

| Feature | Status | What is wired / what remains |
|---|---|---|
| Landing page, navigation and FAQ | Works | Public production page and signup/signin links work; Chrome renders the page. Session examples on the landing page are illustrative previews. |
| Email/password registration | Works | Browser signup reaches dashboard; integration tests verify hashed credentials, duplicate-email rejection and password length. |
| Sign-in, sessions and sign-out | Works | Better Auth API, cookie session handling, UI and server guards are connected; auth integration tests pass. |
| OAuth, password recovery and email verification | Absent as user flows | No Google login, forgot-password/reset screens or email delivery configuration. Registration does not require verified email. |
| First-course intake | Works | Topic, goal, level, confidence and optional date connect through server actions to the service. Recursion uses authored content; other topics use generation. |
| Additional course/topic intake | Fixed in PR #1 | The dashboard now offers `/courses/new` after the first enrollment. The original audit identified the missing entry point. |
| Goal, level, confidence and deadline adaptation | Partial | Generated-course planning uses goal and level. Confidence and target date are stored; no deadline scheduler or confidence-driven scheduling was found. Authored recursion drops the selected learning goal and uses the same question bank. |
| Long course-generation experience | Partial | Disabled button and friendly service-error messages exist. No dedicated progress screen, background job, resumable generation or reset-time display. |
| Authored recursion curriculum | Works technically; review pending | Seeded data matches source. Curriculum is still `draft`; human answer-key and free-text rubric review remains open. Serving it is not blocked by draft status. |
| Diagnostic assessment | Works | UI, answer actions, deterministic grading and persistence are wired. Transfer items are reserved; diagnostic cannot earn PROFICIENT. |
| “I don't know” | Works | Browser exercised it without filling answer/confidence. It records a gap, skips grading/diagnosis AI calls for that answer and routes to teaching or feedback. |
| Teaching explanations | Works | Real Gemini explanations shown by service and browser. Stored concept-description fallback works when providers fail. Teaching quality has not had a complete human review. |
| Practice questions and answer inputs | Works | MCQ, exact-value and free-text components connect to submit actions. Selection uses unseen questions and reserves transfer items. |
| Deterministic grading | Works | MCQ/exact answers, numeric comparison and template rules are tested and connected. |
| Free-text rubric grading | Partial; recovery fixed | Evaluator verdicts become a grade in code, with escalation and insufficient-evidence fallback. The UI now exposes Continue for an ungradable answer. No live browser free-text answer was graded in the original audit. |
| Misconception detection and weak-area tracking | Works | Catalog matching first, model fallback, persistence, reactivation and resolution are tested. Real error-analyzer call succeeded. |
| Structured feedback | Works | Real browser feedback view and service responses work. Feedback carries right/wrong/why/correction fields rather than raw agent output. |
| Targeted reteach and retry | Works | Real model reteach and a fresh retry led to transfer and proficiency. Prerequisite routing after repeated errors is integration-tested. |
| Prerequisite check | Works in integration tests | Service transition, view and continue action exist. Not manually traversed in Chrome in this audit. |
| Hint ladder and full-solution confirmation | Identified leak cases fixed | Browser hint reveal worked in the original smoke test. Runtime filtering now covers the reviewed number phrases, narrow ranges, authored hints, and protected rubric text; it is not a guarantee against every possible paraphrase. |
| Transfer questions | Works | Reserved selection and novel variant-group rules are tested; real service run reached PROFICIENT after transfer. |
| Mastery states, evidence and regression | Works in tested flows | Deterministic rules, atomic updates and audit events cover UNKNOWN through MASTERED and REGRESSED. Browser badges and service mastery summaries are wired. |
| Pause, resume and persistent sessions | Works | Chrome pause/resume works against Postgres; service restart persistence and user isolation are tested. |
| End-of-session summary and completion | Works; course detail added in PR #1 | Mastery summary, completed views, and a scoped course-detail page exist. Dedicated session history remains open. Completion may also occur when questions run out; the completed view's wording can overstate learning. |
| Dashboard mastery, weak areas, activity and resume | Works; course association fixed | Real dashboard, repository-backed data and session links are present. New recommendations carry explicit course IDs. Non-review stored recommendations can still age. |
| Next-action recommendation | Course association fixed; scheduling partial | Recommendations now carry an explicit course ID, with legacy fallback. Dashboard review discovery is evaluated for the current date; the rest of the stored learning recommendation can still age. |
| Spaced review and MASTERED | Dashboard discovery fixed; dedicated mode planned | Backend schedules 7/21/60-day reviews. Dashboard due-review entries now start targeted regular sessions. A dedicated review mode and handling exhausted authored question banks remain open. |
| Study-note generation, cache and regeneration | Storage/fallback/freshness defects fixed | The configured schema now includes `study_note`. Fallbacks persist and retry, cached evidence refreshes, and regeneration/export remain connected. Final live browser notes/export traversal remains unverified. |
| Note visuals | Implemented; storage schema fixed | Accessible SVG/table rendering, integrity checks, code-derived stack/tree traces and text alternatives are tested. The live notes smoke run did not prove every visual type. |
| Markdown download | Schema blocker fixed | Auth-protected download and ownership checks exist; real isolated export passed. The configured schema now passes, with final live browser export still unverified. |
| Print/PDF | Partial | Browser print button and print CSS exist. PDF uses the browser's print dialog; no server PDF generation or actual printed/PDF output was verified. |
| Open-topic generation | Works for tested topic; review pending | Programming/maths/physics/chemistry enabled, domain gate, canonical reuse and persistence wired. One fresh maths course passed live; physics/chemistry were not generated live in this audit. |
| Generated question verification | Works within known limits | Structural rules, computed answers, Pyodide and independent solver are connected. Quantitative program results also need independent solver agreement. Machine agreement is not proof of semantic correctness. |
| Question-bank top-up | Works in integration tests | Generated concepts top up when exhausted; failed top-up falls back gracefully. Authored recursion has a finite bank. No live exhausted-bank generation was forced. |
| Course reuse and limits | Works in integration tests; hardening gap | Aliases, canonical reuse, race-safe persistence, five new curricula per rolling day and work budgets exist. Limits do not reserve capacity atomically across parallel requests; failed builds do not count as created curricula. |
| Formula/template expression engine | Works | Restricted expression parser, rational/numeric arithmetic, formatting, tolerance, distractors, seeds and property checks are tested. Quantitative template authoring is connected to generation. |
| Curated formula/constant/periodic-table library | Foundation only | Library and tests exist, with formulas marked unreviewed. No production consumer connects `FORMULAS`, `CONSTANTS_TABLE` or `PERIODIC_TABLE` to generation. Some science constants are separately written into prompts. |
| Template storage and retirement | Partial | Generation stores confirmed templates and selection excludes retired templates. No admin screen or authenticated retirement action is exposed. |
| Fact cards and grounded question generation | Foundation only | Entailment checks and fact-card repositories are tested. `groundedQuestions` has no production caller in course generation/service and is not exported by the learning package's public entry. Biology/descriptive subjects are not enabled. |
| Entailment review queue | Foundation only | Queue, list and immutable decisions exist in repositories. Grounded generation returns review items in memory but no production integration persists them into this queue. No `/admin/review` UI. |
| AI gateway, failover and circuit breaker | Works for configured providers | Gemini teaching/planner and CleanAPIs verifier succeeded live; schema validation, retry, circuit breaker and telemetry tests pass. Verifier can fall back to the same Gemini family as the writer, reducing independence. |
| OpenRouter support | Unconfigured | Adapter is tested, key is empty, model IDs remain `TODO-choose-after-benchmark-*`. An OpenRouter key alone will not make those routes usable. |
| Telemetry | Works at persistence layer | Agent runs, trace IDs, latency, tokens, outcomes and recommendations are persisted. No operational dashboard, alerting or retention job exists. Default targets omit pricing rates, so cost estimates are not reliable bill measurements. |
| Benchmarks and evaluation tooling | Partial | Generation/model/tutor harnesses and scoring work. Existing reports include successful and failed runs. Human labels/review and release acceptance remain incomplete. |
| User isolation and stale-write handling | Works in automated tests | Server-derived user IDs, owned-resource queries, guarded pages, optimistic version saves and transactions are implemented. Browser signed-out redirects and nonexistent-resource behavior checked. No complete penetration test was performed. |
| Account settings/deletion/data export | Absent as user flows | No settings page, account deletion action, or full learning-record export. Notes export is the only implemented download flow. |
| Ask-the-tutor chat, exam/assignment mode, projects, document ingestion | Absent | These are proposals/post-MVP scope. Choosing “exam” as a learning goal does not enable exam-mode grading; sessions use learning mode. Student-submitted code is not executed. |
| Deployment and operations | Partial / unverified | Production build and local server work. No deployed URL, deployment pipeline, production monitoring or backup/restore exercise was verified. `neon.ts`/`hello.ts` are infrastructure examples, not evidence that the web app is deployed. |

## Original findings and priorities

These descriptions record the pre-fix reproduction and proposed remedy. The remediation table at the top gives their current disposition.

### 1. Resolved — configured database lacked the study-notes migration

`study_note` is defined by `packages/db/drizzle/0007_dizzy_newton_destine.sql`. All its reads fail with undefined-table code `42P01` against the current connection. `getStudyNote`, note writes and export depend on it. The dashboard advertises “Study notes” for every concept despite this failure.

**Next action:** apply the existing migration to the intended database/branch and check notes pages, generation, regeneration and download there. This audit did not apply it. The standard `db:check` script checks curriculum content only, so it passed while this feature's table was missing.

### 2. Resolved — no way to start a second course from the UI

`apps/web/src/app/(app)/dashboard/page.tsx:65` renders the only start-course form exclusively for accounts with zero courses. Chrome confirmed the form exists before course creation and disappears afterward. `/courses/new` returns 404.

**Next action:** provide an always-available start-course entry and route/form.

### 3. Resolved for reproduced cases — hint leak protection missed number words

`packages/learning/src/checks.ts:47` checks expected-answer strings. For an exact answer of `4`, `leaksAnswer(q, "The answer is 4.")` is true but `leaksAnswer(q, "The answer is four.")` is false. Free-text answers do not have equivalent protected answer strings. Authored hints bypass this generated-hint check, and generated reteach prose is not passed through it.

The stronger number-word/range checker exists in `tutor-eval/leakcheck.ts`, but the application does not use it. Stored evaluation evidence also found leaked hints. **Next action:** bring effective leak checks into runtime paths and review authored hints and reteach behavior.

### 4. Resolved — notes fallback success produced no visible notes in the web flow

When the model fails, `notes/service.ts:141` returns a fallback without saving it. `requestNotesFlow` reduces the returned view to `null`; `requestNotesAction` returns only an error field and revalidates. The next page read finds no stored note and shows the original empty state again. The fallback display branch cannot show that transient result. This was observed in the sandbox provider-failure run; export then returned `not_found`.

**Next action:** return and display the fallback, or make failure explicit and retryable. Preserve the intended policy for storing fallback notes.

### 5. Dashboard discovery resolved — due reviews were not reliably surfaced

`getDashboard` reads the last stored recommendation (`service.ts:846`) and does not calculate due reviews for the current date. Advancing time alone cannot produce a dashboard review prompt. Dashboard action labels also omit `review`. Backend review routing exists when learning operations recalculate it; review UI is explicitly still planned.

**Next action:** calculate current review availability on dashboard load and expose a reachable review action with adequate questions.

### 6. Medium — important backend modules have no product integration

Curated formulas/reference data, fact cards, grounded question generation and entailment review repositories all exist, but the student generation flow does not call those library paths. The test named “go to the teacher queue” checks returned review objects, not an integrated persisted teacher queue. No admin/review route exists.

**Next action:** either wire the intended pipelines and review controls or explicitly label them as foundations in project status.

### 7. Resolved — stored note evidence could become stale without a warning

`currentHash` hashes curriculum version, verified question IDs and misconception IDs. It does not include attempts, mastery state, or the counts shown under “How you earned this.” An existing test deliberately expects answering another question not to mark notes out of date. Consequently those evidence figures can remain stale without the page's freshness warning.

**Next action:** refresh evidence at read time or distinguish content freshness from evidence freshness.

### 8. Error recovery resolved; synchronous generation remains

Friendly messages cover expected `Result` errors, but database exceptions can escape the service and actions. There is no app error boundary/retry screen. The missing notes table is one actual trigger. Long generation remains one synchronous request, with button copy claiming “up to a minute” despite provider retries/timeouts that can exceed that.

**Next action:** expose retryable error states and a generation experience that reflects actual work duration.

### 9. Resolved — recovery action for an ungradable answer was not rendered

`view.ts` adds `continue` to allowed actions when a practice/transfer question has an `ungradedNotice`. `service.ts` supports continuing to another question in that state. However, `views/practice-question.tsx` only renders the notice and `QuestionForm`; it never renders a continue/skip button. The notice tells the student they can move on, but the UI requires retrying, choosing “I don't know,” or leaving the session instead.

**Next action:** render the permitted continue action so provider/grading failures do not trap students on the same question.

### 10. Lower severity — input and navigation inconsistencies

- Free-text UI and server-action schema accept 5,000 characters; service limit is 4,000 (`service.ts:81`). Answers of 4,001–5,000 characters can be entered but rejected.
- Date validation accepts a date-shaped string and JavaScript parsing; impossible calendar dates can normalize into another date. There is no deadline-based learning policy.
- Dashboard recommendation course is inferred from shared concept IDs instead of carrying a course ID; duplicate enrollments in the same curriculum can select the wrong enrollment.
- Course “status” remains a stored field; a completed session is not evidence of a complete course-management lifecycle.
- There are no dedicated course-detail, concept-mastery/practice, settings or review pages. The concept route currently presents study notes.
- The original Turbopack warnings from host Node-path discovery were resolved in PR finalization. A deployed environment and its installed Node/Pyodide runtime still need separate verification.

## Evaluation and documentation accuracy

The progress checklist is stale: it reports 201 tests, a 58-question recursion bank and 10 misconceptions, while the current checks show 482 tests, 61 questions and 12 misconceptions. It also says generation has not been run while later items and local reports record successful runs. README/landing copy names programming and maths while current generation enables physics and chemistry as well.

Historical reports are useful evidence, not current guarantees. The 10 October generation benchmark reports all automatic gates passing across 16 supported topics; human answer-key review remains open. A 12 October Flash-lite report shows hint performance at 83% against a 90% bar, with two answer leaks and two network failures, and hard evaluator performance at 88%. The 11 October prose eval summary predates those reports. A 3.8-Flash historical run was dominated by service/quota failures; the planner did succeed during this audit. None of these observations establishes broad educational quality.

The release-review tasks O-006 through O-011 remain open: core-loop, mastery, grading, injection/leakage, UX and MVP approval. The curriculum and formula data are not signed off by a human reviewer; tutor evaluation cases explicitly carry `human_reviewed: false`.

## Evidence files

- `AUDIT_DATABASE_2026-10-18.json` — read-only checks for all 26 mapped tables.
- `AUDIT_RUNTIME_2026-10-18.json` — real-model service events; 18 provider attempts, all succeeded in that run; includes generation statistics.
- `AUDIT_BROWSER_2026-10-18.json` — headless Chrome interaction results and audit-account cleanup result.
- `AUDIT_LANDING_2026-10-18.png`, `AUDIT_SESSION_2026-10-18.png`, `AUDIT_DASHBOARD_2026-10-18.png` — browser screenshots.
- `packages/learning/src/audit/runtime.ts`, `packages/db/src/audit/db.ts`, `packages/db/src/audit/browser.ts` — manual reproduction scripts for this audit. Runtime generation uses an isolated in-memory database and real configured model providers. Browser verification creates a temporary account in the configured database, then deletes that account using both its ID and email. Read [the reproduction notes](AUDIT_REPRODUCTION.md) before running these scripts.

Remaining verification: every browser branch and visual type, a real Postgres concurrency suite, live physics/chemistry generation, printed/PDF output, human content/evaluation review, and any deployed environment. Existing automated coverage is identified above rather than presented as manual verification.
