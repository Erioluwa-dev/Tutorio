# 14 — Phase 3g build plan (E-004 to E-022)

Planning doc. It turns `12_MATERIALS_AND_EXAM_PREP.md` (decisions D-9 to D-11) into tasks that builders can run **in parallel, in separate worktrees**, without colliding. Task IDs match `08_EXECUTION_PLAN.md` and `TASK_BOARD.json`; this document does not change either (the Architect does).

Done before this plan: E-001, E-002 (modules, migration 0016), E-003 (upload kinds, 0018), E-014 (AI notice and content reports, 0019), E-018 (C sandbox, 0017). Running alongside: V-001 to V-004 (frontend redesign).

Contents: 1. Rules for every builder · 2. New decisions D-12 to D-33 · 3. Shared contracts · 4. Wave 0 · 5. Tasks · 6. Execution schedule · 7. Frontend follow-ups (V-005 to V-011) · 8. What needs people or real providers.

---

## 1. Rules for every builder

These apply to every task below. A task section only lists what is specific to it.

1. **Migrations.** Generate your migration with `bun run --cwd packages/db db:generate`, name it after the task (`NNNN_e005_past_papers`), and treat the number as "next number at merge": the Architect renumbers migrations and their snapshots when merging. Never edit an existing migration.
2. **Schema files (D-12).** New tables go in a new file `packages/db/src/schema/<area>.ts` that imports existing tables from `../schema` (never the other way round, so there is no import cycle). Export it from `packages/db/src/index.ts` with one line. Changes to **existing** tables in `packages/db/src/schema.ts` are made only by the task named as that wave's schema owner (section 6).
3. **Export lines.** New modules are exported through one line each in `packages/db/src/index.ts`, `packages/learning/src/index.ts`, `packages/core/src/index.ts` or `packages/learning/src/materials/index.ts`. Conflicts on those lines are expected and trivial; conflicts inside logic are not allowed, so never edit a function another task in your wave owns.
4. **Registries instead of shared edits.** Material-kind handlers (contract C-3) are registered with one line in `apps/web/src/lib/material-handlers.ts`; job handlers and sweeps (C-2) with one line in `apps/web/src/lib/jobs.ts`; prompt-check cases in a new file `packages/learning/src/prompt-check/cases-<area>.ts` plus one spread line in `prompt-check/cases.ts`; module page sections with one entry in `apps/web/src/app/(app)/semester/[moduleId]/_backend/sections.tsx`.
5. **UI (D-29).** Backend tasks build plain, working UI in new component files under a `_backend/` folder next to the route they serve, using the V-001 classes (`btn btn-primary`, `btn btn-secondary`, `btn btn-quiet`) once V-001 has merged and plain `<button>` before. A page file gets at most one import and one element line per task. No new rules in `globals.css`. The frontend agents restyle later (section 7).
6. **Roles and tiers.** Each task declares its runtime role names as constants in its own module (do not edit `ROLES` in `agents.ts` unless the task section says so). Code asks for a tier (`fast`, `standard`, `reasoning`, or the existing `verifier` tier used for independent solves), never a model. Every agent output uses the 03 contract (`result`, `evidence`, `confidence`, `identified_uncertainties`, `recommended_next_action`) with flat schemas: empty strings and arrays mean "none", no nullable fields.
7. **Untrusted text.** Uploaded text, extracted questions, mark schemes, student answers and model output from an earlier call reach a model only through `fence()` (or `fenceNotes()`), under the upload rule in `materials/prompts.ts`. Nothing inside a fence can change role, tier, grading mode or hint level. Logs carry ids, counts, kinds and codes, never content.
8. **D-5 stays.** Models produce evidence. Code decides key status, grades from keys and rubric verdicts, mastery, priority and next action.
9. **Model failure.** Every agent call goes through `runAgent` (or `runAgentWithRun`, C-6) under a budget. A null result means no evidence and no state change; the task section names the fallback.
10. **Docs.** Builders do not edit `02`, `04`, `08`, `PROGRESS.md`, `LOGBOOK.md` or `TASK_BOARD.json`. Put doc changes in the handoff (`09` format) and the Architect applies them at merge. `.env.example` is edited only by the task that the schedule names for it in that wave.
11. **Done means** `bun run typecheck`, `bun run lint` and `bun run test` green, the task's failure paths tested, and, for tasks with migrations, `bun run test:pg` green on the touched db tests.

---

## 2. New decisions (D-12 onward)

Recorded here; the Architect copies them into `02_SYSTEM_ARCHITECTURE.md` at merge.

| ID | Decision | Reason |
|---|---|---|
| D-12 | New tables live in `packages/db/src/schema/*.ts` (drizzle config takes a glob); existing tables change only through the wave's single schema owner. | Parallel worktrees can add tables without conflicting inside `schema.ts`. |
| D-13 | **One shared concept map per module** (a generated curriculum linked to the module), built from the seeded outline plus the requesting student's syllabus uploads. It stores concept names, descriptions, prerequisites and misconceptions only, never passages. Questions for a concept are generated lazily from that public concept text, never from a student's private notes. | Blueprints, sharing and cross-module links need stable shared concept ids; nothing private leaks into shared questions. |
| D-14 | Extracted past-paper and assignment items are ordinary `question` rows (source `past_paper` or `assignment`) in the module's curriculum, with metadata in `past_question`. `loadCurriculum` excludes them; each student's view merges in only the items visible to them. | Attempts, grading, selection and re-grading reuse one path, and private items never enter the shared curriculum cache. |
| D-15 | `question.key_status` is nullable: null means "not under D-10" (authored and generated questions, governed by `verification_tier`). An open "wrong answer" report sets any question, generated ones included, to `disputed` until a reviewer decides or the report is closed; other report reasons do not. | Implements E-014's "reports mark the question disputed" without a second status system. |
| D-16 | Key rules are tightened in four places: (a) a maths **tool** result is a SymPy run of a program written by a `key.formalizer` call, and it verifies only together with one agreeing independent source (a solve on another provider, or a mark scheme); (b) a mark scheme verifies a closed item only after at least one independent solve has run and none disagrees; (c) "different providers" means a different `provider` in the `RunRecord` of the call that actually answered; (d) an admin's latest decision beats every teacher decision regardless of order. | (a) G-010 found model-written programs confirming wrong keys (D-L12); (b) catches mis-extracted mark schemes cheaply; (c) failover can silently land two calls on one provider; (d) makes "admins can override teachers" unambiguous. |
| D-17 | Attempts made while a key was `unkeyed` or `proposed` are re-graded when it becomes `verified` and then count. A correction may lower a mastery state (rules `regrade.key_corrected`, `regrade.question_retired`); this is the only exception besides REGRESSED to "state never decreases". | "Store now, verify later" is the point of D-10; a wrong key must be able to take back mastery it gave. |
| D-18 | `attempt.session_id` becomes nullable and `attempt.mode` is added (`session`, `past_paper`, `mock`, `assignment_guided`, `assignment_help`). An answer given after viewing a Help solution is stored with `max_hint_level = 5`; mock attempts count as transfer items. | Past-paper practice, mocks and assignments produce evidence outside the session state machine; level 5 reuses the existing lockout rule exactly. |
| D-19 | Background work uses a Postgres `job` table with a lease-based claim (`FOR UPDATE SKIP LOCKED`), run by a secret-protected route hit by a platform cron every minute and kicked with Next's `after()` when work is enqueued. Change-driven work (re-grading) is found by sweeps that compare versions, not by callers enqueueing it. | No new infrastructure; idempotent; decouples the tasks that change keys from the task that re-grades. |
| D-20 | No diagram cropping in this phase. Extraction keeps a text description of the diagram and its page number; the student can open that page of their own file. Items that need the picture are marked `needs_diagram` and are excluded from automatic keying and mock exams. | Rendering PDF pages to images needs a canvas runtime the server does not have; a wrong crop is worse than a page link. |
| D-21 | Exact-fingerprint merging across students happens only between items whose contributors have opted in to sharing; private items merge only with the same student's own items. A merged-away row that already has attempts becomes a hidden alias of the surviving row and follows its key. When the last active contributor of an unshared item deletes their file, the item's text is scrubbed and it is retired. | Combining evidence across students is sharing, so it needs consent; deleting a file must delete what was extracted from it. |
| D-22 | A mark scheme is linked by the student to one of their own past papers at upload; matching is by normalised question number within that paper. | Deterministic, explainable, and far cheaper than asking a model to match. |
| D-23 | Exam weight per concept = 0.8 × its share of marks over the last 5 papers + 0.2 / (number of concepts); priority = weight × (1 − mastery estimate), with estimates UNKNOWN 0, INTRODUCED 0.1, REGRESSED 0.3, DEVELOPING 0.4, PROFICIENT 0.8, MASTERED 0.95. | The syllabus prior keeps never-examined topics from scoring zero; a fixed table keeps priority auditable. |
| D-24 | Cross-module prerequisites are separate concept-to-concept links proposed by a `module.linker` call and validated in code (ids exist, no cycles, at most 3 per concept). They act through the next-action policy, which sends the student to the other module's course; curricula are never mixed. | A session teaches one curriculum; routing keeps the state machine unchanged. |
| D-25 | Factual (group C) generated questions use the module's fact cards (the existing grounded path) when it has them, otherwise examiner plus independent solve (`model_agreed`). New domains are enabled in production only after their G-009 rows pass; non-production can enable them with `GENERATION_EXTRA_DOMAINS`. | Keeps the benchmark as the gate while letting pilots run on staging. |
| D-26 | Statistics and SPSS keys are recomputed with Python's `statistics` module and `mpmath` (already in the sandbox); no SciPy. SQL (E-022) runs through Python's `sqlite3` inside the existing Pyodide sandbox; JavaScript runs in QuickJS compiled to WebAssembly in a child process. | No large new wheel, and the guest never sees Node APIs. |
| D-27 | A mock needs at least 10 verified, servable items; items are drawn per concept in proportion to exam weight (largest-remainder allocation, unseen first); time is 67.5 s per item; the deadline is enforced on the server. Readiness per concept = 0.6 × mock mark share + 0.4 × mastery estimate. | Matches the 40 questions in 45 minutes of the CBT design; readiness stays explainable. |
| D-28 | Assignment items follow D-10 like past questions. Guided attempts count only when the item's key counts; viewing a Help solution records no attempt but marks the item, and any later answer on it is stored at hint level 5. The "similar question" is a verified module question on the same concept. | Rule 2 of `12` (only verified questions move mastery) holds everywhere. |
| D-29 | Backend UI goes in `_backend/` component files; a page gets one import and one element line per task. | Frontend agents own page styling and work at the same time. |
| D-30 | Page numbers of uploaded PDFs are stored per chunk in a side table; note citations are numbers that code checks against the passages actually sent, and invalid ones are removed. | A citation that points nowhere is worse than none. |
| D-31 | A teacher role is always scoped to one institution, optionally to a list of module codes. Teachers verify or dispute; only admins retire, clear a human decision, or grant and revoke teachers. | Least privilege for the first human reviewers. |
| D-32 | Rubric grading passes E-017 when, against human marks: outcome agreement ≥ 80%, quadratic-weighted kappa ≥ 0.70, AI "correct" where the human gave "incorrect" ≤ 5%, and no criterion's agreement < 70%, over at least 60 answers to at least 6 questions. Until then `OPEN_KEYS_COUNT_FOR_MASTERY` stays `false`. | A false "correct" is the costly error (false mastery); the bar must be checkable. |
| D-33 | Key resolution budget: per module and UTC day 300 calls and 2,000,000 tokens; per question at most 3 runs of at most 5 calls each; per paper extraction 8 calls and 200,000 tokens. | Bounds the cost of a large shared bank. |

---

> **Architect update after E-016:** fact cards import with `bun run --cwd packages/learning facts:import <file>` (header `# UNILAG:COS101 | Subject`, one card per paragraph); the domain benchmark is `bun run bench:generation -- --domain communication,computing,social_studies,statistics`; `modules/jobs.ts` passes the module's fact cards to concept generation.
>
> **Architect update after E-017:** the evaluation CSV may carry an optional `grading_mode` (learning or exam); a marker id starting with `synthetic-` makes a run synthetic, and a synthetic run can never open the gate.
>
> **Architect update after E-004:** `ModuleServiceOptions` also takes optional `codeRunner`, `mathChecker`, `onTelemetryError` and `newId`; the module page renders the sections registry with V-002's `renderModuleSections`; sections load their own data at render time (the registry test renders with no database); `/api/jobs/tick` needs `JOBS_SECRET` and a platform cron every minute.
>
> **Architect update after E-006 (D-34):** AI marking points are capped at 6 to fit `RubricSchema.must_include`; past and assignment items are governed by key status, not `verification_tier`.

> **Architect update after E-012:** grounded concept notes are stored per course, with a legacy read path for version-1 notes. Saved notes and sheets keep their prose when an upload is deleted, remove affected citations, and offer a rebuild. Migration 0023 also tracks reservations so notes and sheets share a daily allowance and a slow build cannot replace newer saved work.

> **Architect update after E-019:** the learning session keeps its current course while a cross-module offer is open. The destination is checked again before launch, and Today prioritizes the offer while the link still exists and mastery is weak. Link jobs get at most two claims per map version, with one model call per claim and recorded token use carried forward.

> **Architect update after E-008:** review and teacher routes use the shared app chrome with their own 404 guard. A reviewer can pin a question only after a student has shared it. Grading uses the live key, and weighted marking changes advance the key version when the winning scheme changes.

## 3. Shared contracts

Defined once, by the owning task, and used unchanged by the others. Signatures are the contract; builders may add private helpers but not change these without the Architect.

| ID | Contract | Lives in | Owner | Used by |
|---|---|---|---|---|
| C-1 | Key status rules: `resolveKey`, `keyCountsForMastery`, `keyClassFor`, `practiceUse`, `canonicalKey`, `toRubric`, `OPEN_KEYS_COUNT_FOR_MASTERY` | `packages/core/src/key-status.ts` | E-006 | E-005, E-007, E-008, E-009, E-013, E-015 |
| C-2 | Job queue and runner: `enqueueJob`, `claimJobs`, `completeJob`, `failJob`, `createJobRunner`, `JobHandler`, `JobSweep` | `packages/db/src/repo/jobs.ts`, `packages/learning/src/jobs/` | E-004 | E-005, E-007, E-009, E-019, E-020 |
| C-3 | Material kind handlers: `MaterialKindHandler` | `packages/learning/src/materials/handlers.ts` | E-004 | E-005, E-007, E-013, E-020 |
| C-4 | Evidence on a key: `addKeyEvidence`, `withdrawKeyEvidence`, `recomputeKeyStatus`, `listKeyEvidence` | `packages/db/src/repo/keys.ts` | E-006 | E-005, E-007, E-008, E-010 |
| C-5 | Standalone evidence attempts: `recordEvidenceAttempt` | `packages/learning/src/evidence-attempts.ts` | E-006 | E-005, E-013, E-015 |
| C-6 | Agent call with the answering target: `runAgentWithRun`, `AgentCall.avoid`; gateway `CallInput.avoid` | `packages/learning/src/env.ts`, `packages/ai/src/gateway.ts` | E-007 | E-007 (later E-021) |
| C-7 | Module map and module courses: `getModuleMap`, `ensureModuleCourse`, `startModuleSession`, `moduleOfCourse` | `packages/learning/src/modules/service.ts`, `packages/db/src/repo/module-map.ts` | E-004 | E-005, E-011, E-012, E-013, E-015, E-019, E-020 |
| C-8 | Question extraction from a document: `extractQuestionItems` | `packages/learning/src/past-papers/extract.ts` | E-005 | E-013 |
| C-9 | Single-question practice: `createQuestionPracticeService` | `packages/learning/src/past-papers/practice.ts` | E-005 | E-013, E-015 |
| C-10 | Blueprint and priority: `computeBlueprint`, `studyPriority`, `MASTERY_ESTIMATE` | `packages/core/src/blueprint.ts` | E-011 | E-015, E-020 |
| C-11 | Mastery replay: `replayMastery`, `correctionEvent` | `packages/core/src/regrade.ts` | E-009 | (E-009 only; exported for tests and audits) |
| C-12 | Reviewer scope: `Reviewer`, `canReviewModule`, `canRetire`, `canClear`, `canGrant` | `packages/core/src/reviewer-scope.ts` | E-008 | E-008 |

The TypeScript for each contract is in the owning task's section.

---

## 4. Wave 0 (Architect, before wave 1)

One small commit on the integration branch so every wave-1 worktree starts from the same base:

1. `packages/db/drizzle.config.ts`: `schema: ["./src/schema.ts", "./src/schema/*.ts"]`.
2. Create the three empty registries so tasks only append lines: `apps/web/src/lib/material-handlers.ts` (`export const materialHandlers: MaterialKindHandler[] = [];` with the type imported once E-004 lands; until then `unknown[]`), `apps/web/src/lib/jobs.ts` (`export const jobHandlers = {}; export const jobSweeps = [];`), `apps/web/src/app/(app)/semester/[moduleId]/_backend/sections.tsx` (`export const moduleSections: ModuleSection[] = [];` and its type `{ id: string; render: (moduleId: string, userId: string) => ReactNode }`), rendered by one line in the module page.

If the Architect prefers, E-004 does item 2 in wave 1 and the others wait; the schedule assumes wave 0.

---

## 5. Tasks

Each task: objective and acceptance, data model, contracts, AI usage, file ownership, tests, non-goals, UI. "Owns" means the task may create or edit these paths in its wave; anything else is read-only for it.

### E-004 — Module concept map, module courses, job queue, material handlers

**Wave 1 · Sonnet.**

**Objective.** An enrolled student can build their module's concept map (once per module, shared), study any concept of it through the normal learning loop, and have module uploads mapped to its concepts. Long work runs in the background with a visible status.

**Acceptance.**
1. On a module with no map, an enrolled student presses "Build the course map"; a `module.build_map` job runs the module planner over the outline (and their syllabus uploads, fenced) and stores a generated curriculum with 6 to 30 concepts, in outline order, linked to the module. A second request while it runs returns the same job; after it succeeds, every student of the module sees the same map with no model call.
2. A module whose `domain` is not in `enabledDomains` (D-25) is refused with "Courses in this subject aren't available yet" and no model call. A module with no outline and no syllabus, notes or past paper uploads (PHY107 today) is refused with "This course has no outline yet; upload one to build its map".
3. The planner output is validated in code: keys made unique and safe, unknown prerequisites dropped, cycles broken by dropping the edge that closes them, 6 to 30 concepts or the build fails cleanly (job `failed`, note code shown, retry allowed after 1 hour).
4. "Study this course" creates (or reuses) the student's course for the module, then starts a session on the recommended concept. If that concept has no verified questions yet, a `module.generate_concept` job generates them through the D-8 verification (`generateConceptQuestions`), and the student sees the existing generating screen until it finishes; a concept that cannot reach 3 practice questions and 1 transfer item is marked `failed` and the policy skips it.
5. After a map exists, existing and new module uploads of every enrolled student are mapped to its concepts (`material_chunk_concept`), through a `module.map_chunks` job per student and module.
6. A registered `MaterialKindHandler` runs after an upload is ready and before it is deleted; handler failures are recorded and never fail the upload.
7. `POST /api/jobs/tick` with the correct `x-jobs-secret` runs due jobs for up to 50 seconds; without it, 404. A job that throws is retried with backoff (1 min, 10 min, 1 h) up to `max_attempts`, then `failed`; an expired lease is reclaimed.
8. The build counts as one course-generation attempt against the student's daily limit (`reserveCourseGeneration`).

**Data model** (new file `packages/db/src/schema/modules-map.ts`, plus `schema/jobs.ts`):

- `module_curriculum`: `module_id text PK → module.id ON DELETE CASCADE`; `curriculum_id text NOT NULL UNIQUE → curriculum.id ON DELETE CASCADE`; `built_by text NULL → user.id ON DELETE SET NULL`; `built_from jsonb NOT NULL` (`{ outline: boolean; syllabusFiles: number; notesFiles: number }`, counts only); `created_at`.
- `module_concept`: `concept_id text PK → concept.id ON DELETE CASCADE`; `module_id text NOT NULL → module.id ON DELETE CASCADE`; `outline_topic integer NULL` (1-based index into `module.topics`, null when the planner added it); index `(module_id)`.
- `concept_generation_state`: `concept_id text PK → concept.id ON DELETE CASCADE`; `status concept_generation_status NOT NULL DEFAULT 'pending'` (enum `pending`, `generating`, `ready`, `failed`); `attempts integer NOT NULL DEFAULT 0`; `last_attempt_at timestamptz NULL`; `ready_at timestamptz NULL`.
- `module_course`: `course_id text PK → course.id ON DELETE CASCADE`; `module_id text NOT NULL → module.id ON DELETE CASCADE`; `user_id text NOT NULL → user.id ON DELETE CASCADE`; unique `(user_id, module_id)`.
- `job` (in `schema/jobs.ts`): `id text PK`; `kind text NOT NULL`; `dedupe_key text NULL`; `payload jsonb NOT NULL DEFAULT '{}'`; `user_id text NULL → user.id ON DELETE CASCADE`; `status job_status NOT NULL DEFAULT 'queued'` (enum `queued`, `running`, `succeeded`, `failed`, `cancelled`); `attempts integer NOT NULL DEFAULT 0`; `max_attempts integer NOT NULL DEFAULT 3`; `run_after timestamptz NOT NULL DEFAULT now()`; `locked_until timestamptz NULL`; `last_error text NULL` (a code, never content); `result jsonb NULL` (ids and counts only); `created_at`; `updated_at`. Partial unique index `(kind, dedupe_key) WHERE status IN ('queued','running')`; index `(status, run_after)`; index `(user_id, created_at)`.
- `job_sweep_state`: `name text PK`; `last_run_at timestamptz NOT NULL`.

The module curriculum is a normal curriculum: slug `mod-<institution>-<code>` lowercased and kebab-cased, `status 'generated'`, `generation = { domain, topic: "<CODE> <title>", goal: "exam", level: "intermediate" }`, concept ids namespaced by slug (`assembleCurriculum`). It is stored with no questions; `validateCurriculum` is run and only its structural errors (`unknown_prerequisite`, `prerequisite_cycle`, `unknown_concept_*`) are fatal.

**Contracts.**

```ts
// C-2: packages/db/src/repo/jobs.ts
export type JobRow = typeof job.$inferSelect;
export interface NewJob { kind: string; dedupeKey?: string; payload?: Record<string, unknown>; userId?: string; runAfter?: Date; maxAttempts?: number }
export function enqueueJob(db: Db, input: NewJob, now: Date): Promise<{ id: string; created: boolean }>; // dedupe returns the live job
export function claimJobs(db: Db, opts: { kinds: readonly string[]; limit: number; now: Date; leaseMs: number }): Promise<JobRow[]>;
export function completeJob(db: Db, id: string, result: Record<string, unknown> | null, now: Date): Promise<void>;
export function failJob(db: Db, id: string, code: string, now: Date, retryInMs: number | null): Promise<void>; // null = no retry
export function getUserJob(db: Db, userId: string, id: string): Promise<JobRow | null>;

// C-2: packages/learning/src/jobs/runner.ts
export type JobOutcome = { ok: true; result?: Record<string, unknown> } | { ok: false; code: string; retry: boolean; retryInMs?: number };
export type JobHandler = (job: JobRow, ctx: JobContext) => Promise<JobOutcome>;
export interface JobSweep { name: string; everyMs: number; run(ctx: JobContext): Promise<number> } // returns jobs enqueued
export interface JobContext { db: Db; now: () => Date; enqueue(input: NewJob): Promise<{ id: string; created: boolean }> }
export function createJobRunner(opts: { db: Db; now: () => Date; handlers: Readonly<Record<string, JobHandler>>; sweeps?: readonly JobSweep[]; leaseMs?: number }): {
  tick(opts: { limit: number; budgetMs: number }): Promise<{ ran: number; failed: number; swept: number }>;
};

// C-3: packages/learning/src/materials/handlers.ts
export interface ReadyUpload { userId: string; owner: MaterialOwner; upload: MaterialView; chunks: readonly { id: string; position: number; text: string }[] }
export interface MaterialKindHandler {
  kinds: readonly MaterialKind[];
  /** After the upload is stored, chunked and mapped. No transaction is open. Must not throw (the service catches and logs a code). */
  onReady(upload: ReadyUpload): Promise<void>;
  /** Before the upload row and its chunks are deleted. */
  onDelete?(input: { userId: string; uploadId: string; owner: MaterialOwner; kind: MaterialKind }): Promise<void>;
}
// MaterialsServiceOptions gains: handlers?: readonly MaterialKindHandler[]

// C-7: packages/db/src/repo/module-map.ts
export function getModuleCurriculum(db: Db, moduleId: string): Promise<{ curriculumId: string; slug: string } | null>;
export function moduleOfCurriculum(db: Db, curriculumId: string): Promise<ModuleRow | null>;
export function moduleOfCourse(db: Db, userId: string, courseId: string): Promise<ModuleRow | null>;
export function ensureModuleCourse(db: Db, userId: string, moduleId: string, curriculumId: string): Promise<string>; // course id, race-safe
export function listModuleConcepts(db: Db, moduleId: string): Promise<{ conceptId: string; outlineTopic: number | null; generation: ConceptGenerationStatus }[]>;

// C-7: packages/learning/src/modules/service.ts
export interface ModuleService {
  getModuleMap(userId: string, moduleId: string): Promise<Result<ModuleMapView>>; // concepts with mastery; status none | building | ready | refused
  requestModuleMap(userId: string, moduleId: string): Promise<Result<{ jobId: string } | { ready: true }>>;
  startModuleSession(userId: string, moduleId: string, conceptId?: string): Promise<Result<{ sessionId: string } | { preparingJobId: string }>>;
}
export function createModuleService(opts: { db: Db; gateway: LlmGateway; learning: LearningService; jobs: Pick<JobContext, "enqueue">; now: () => Date; runs?: RunBuffer; generation?: Partial<GenerationLimits> }): ModuleService;

// packages/learning/src/generation.ts (E-004 owns this edit in wave 1)
export function generateConceptQuestions(env: Env, scope: Scope, ctx: CourseContext, all: readonly PlannedConcept[], concept: PlannedConcept): Promise<QuestionDraft[] | null>;
// = the existing verifiedQuestions with the NEW_COURSE thresholds; CourseContext is exported.
```

**AI usage.**
- `module.planner`, `reasoning` tier. Inputs: module code, title, level, units (plain), the outline topics (fenced `course-outline`), up to 20,000 characters of the requester's `syllabus` uploads (fenced `syllabus`), and only when the outline is empty and there is no syllabus, up to 20,000 characters of their notes and past papers (fenced `uploaded-notes`). Output schema `ModulePlannerSchema = contract({ refusal: string, concepts: [{ key, name, description, outline_topic: number /*0 = none*/, prerequisite_keys: string[], difficulty: 1-5, misconceptions: [{ key, description }] }] })`. The prompt forbids copying passages. Budget: 2 calls (one retry on invalid output), 120,000 tokens. Fallback: build fails with `map_failed`, retry after 1 hour.
- Concept questions: the existing `examiner`, `template_author` and `solver` roles through `generateConceptQuestions`, with the concept text only. Budget per concept: 10 calls, 60,000 tokens. Fallback: concept `failed`, retried by the next session start after 1 hour, at most 3 attempts.
- Chunk mapping: the existing `material.map` role (`fast`).

**File ownership.** `packages/db/src/schema/modules-map.ts`, `schema/jobs.ts`, `repo/module-map.ts`, `repo/jobs.ts` (+ tests), export lines in `db/src/index.ts`; `packages/learning/src/modules/**`, `learning/src/jobs/**`, `learning/src/materials/handlers.ts`, `learning/src/materials/service.ts` (handler calls and module chunk mapping only), `learning/src/generation.ts` (the export above only), export lines in `learning/src/index.ts` and `materials/index.ts`; `apps/web/src/app/api/jobs/tick/route.ts`, `apps/web/src/lib/jobs.ts` and `material-handlers.ts` (types and wiring), `apps/web/src/lib/server.ts` (getModules, getJobRunner, handler wiring), `apps/web/src/lib/module-actions.ts`, `apps/web/src/app/(app)/semester/[moduleId]/_backend/**` (map section), one line in the module page, `.env.example` (`JOBS_SECRET`).

**Tests.** core-free planner validation (dup keys, unknown prereqs, cycles, 5 and 31 concepts) as pure functions; db: job claim under two concurrent claimers on real Postgres (`test:pg`), lease expiry, dedupe, backoff; learning with the fake gateway: build success, refused domain (no call), no outline, invalid planner output then retry, budget stop, second request reuses the job, concept generation success and thin concept → `failed`, mapping of pre-existing chunks after the build, a throwing handler does not fail the upload; web: tick route rejects a wrong secret (constant-time compare) and runs with the right one.

**Non-goals.** Rebuilding or editing a map after students have attempts (an admin rebuild is a later task); per-student maps; grounding generated questions in notes; teaching from notes.

**UI.** A "Course map" section on the module page: build button, building status (polls the job), refusal message, concept list with mastery badges and a "Study" button per concept, and "Study this course". Plain.

---

### E-005 — Past paper extraction and review

**Wave 2 · Sonnet.** Depends on E-004 (map, handlers, jobs) and E-006 (tables, key status).

**Objective.** A `past_paper` upload in a module becomes question items the student checks and confirms; confirmed items appear with their answer status and can be practised.

**Acceptance.**
1. A ready `past_paper` upload enqueues `past_paper.extract`. With no module map yet, the paper waits in `awaiting_map` and a sweep re-enqueues it within 5 minutes of the map existing.
2. Extraction produces items with number and sub-part (`1`, `1b`, `1b(i)` normalised), parent, shared stems stored once, marks, item type, MCQ options, code and its language, a diagram note, concept tags from the module map, and paper metadata (year, session, semester, label). Every item starts private and `unkeyed`, as a draft.
3. Validation in code: numbers unique per paper, MCQ 2 to 8 options with unique ids `a`-`h`, `code` items carry code, prompt 1 to 4,000 characters, marks in (0, 100]; an item with no valid concept tag gets `needs_tag` and the review screen asks for one; an item whose diagram is essential is `needs_diagram` (D-20).
4. The review screen lets the student fix a typo, change type, marks, options or tag, split an item, merge two items, delete an item, and confirm the paper. Confirming computes fingerprints and merges exact duplicates of the student's own earlier items (D-21); unconfirmed items are never practised or keyed.
5. An answer printed on the paper itself becomes `mark_scheme` evidence for that item (C-4).
6. A confirmed item can be practised: `proposed` and `verified` items are graded against the key with the right label; `unkeyed` and `disputed` items record `insufficient_evidence` and say "This answer hasn't been verified yet". Attempts are recorded through C-5 with mode `past_paper`.
7. Deleting the upload withdraws its contributions and evidence; items no one else holds are scrubbed and retired (D-21). Account deletion does the same through the cascades.
8. Extraction stays within D-33 and a paper longer than 6 windows of 15,000 characters fails with `too_long_for_extraction`.

**Data model.** No new tables: uses `past_paper`, `question_stem`, `past_question`, `past_question_contribution` from E-006. Question rows: `curriculum_id` = module curriculum, `source 'past_paper'`, `variant_group 'pp-' + fingerprint`, `is_transfer false`, `difficulty 3`, `answer_type` from item type (`mcq` → `multiple_choice`; `exact_value`, `calculation` → `exact_value`; `short_answer`, `essay` → `free_text`; `code` → `code` when the student writes code, else `exact_value` for predict-the-output), `verification_tier 'unverified'`, `key_status 'unkeyed'`.

**Contracts.**

```ts
// packages/core/src/past-paper.ts (E-005)
export function normalizeItemNumber(raw: string): string | null;     // "Q1 (b)(ii)" -> "1b(ii)"
export function normalizeQuestionText(text: string, options?: readonly string[]): string; // NFKC, lowercase, numbering and punctuation stripped, options sorted
export function fingerprintQuestion(text: string, options?: readonly string[]): { exact: string; simhash: string; numberTokens: string };
export function sameQuestion(a: QuestionPrint, b: QuestionPrint): boolean; // exact match, or simhash Hamming <= 3 AND identical numberTokens AND same item type

// C-8: packages/learning/src/past-papers/extract.ts
export interface ExtractedItem { number: string; parent: string | null; stemKey: string | null; prompt: string; itemType: PastItemType; marks: number | null; options: { id: string; text: string }[]; code: string | null; codeLanguage: CodeLanguage | null; diagramNote: string | null; conceptIds: string[]; printedAnswer: string | null }
export interface Extraction { paper: { year: number | null; session: string | null; semester: "first" | "second" | null; label: string | null }; stems: { key: string; text: string }[]; items: ExtractedItem[]; problems: string[] }
export function extractQuestionItems(env: Env, scope: Scope, input: { text: string; concepts: readonly { id: string; name: string; description: string }[]; purpose: "past_paper" | "assignment" }): Promise<Result<Extraction>>;

// C-9: packages/learning/src/past-papers/practice.ts
export interface QuestionPracticeService {
  view(userId: string, questionId: string): Promise<Result<PracticeItemView>>;  // prompt, options, stem, key status label; never the key before answering
  submit(userId: string, questionId: string, input: { response: string; working?: string[]; mode?: "past_paper" | "assignment_guided" | "assignment_help" }): Promise<Result<PracticeResult>>;
  explain(userId: string, questionId: string): Promise<Result<{ explanation: string; caveat: string | null }>>; // after an attempt only
}
export function createQuestionPracticeService(opts: { db: Db; gateway: LlmGateway; now: () => Date; runs?: RunBuffer; mathChecker?: MathChecker | null; codeRunner?: CodeRunner | null }): QuestionPracticeService;

// packages/learning/src/past-papers/service.ts
export interface PastPaperService {
  listPapers(userId: string, moduleId: string): Promise<Result<PastPaperSummary[]>>;
  getPaper(userId: string, paperId: string): Promise<Result<PastPaperView>>;
  editItem(userId: string, questionId: string, patch: ItemPatch): Promise<Result<null>>;
  splitItem(userId: string, questionId: string, at: { numbers: [string, string]; prompts: [string, string] }): Promise<Result<null>>;
  mergeItems(userId: string, questionIds: [string, string]): Promise<Result<null>>;
  deleteItem(userId: string, questionId: string): Promise<Result<null>>;
  confirmPaper(userId: string, paperId: string): Promise<Result<{ confirmed: number; merged: number }>>;
}
```

**AI usage.** `past_paper.extract`, `standard` tier, one call per window of up to 15,000 characters with 1,000 characters of overlap cut at line breaks (at most 6 windows). Inputs: the window (fenced `paper-text`), the module's concepts as labels `c1..cN` with name and description (fenced `concepts`), the purpose. Output `PaperExtractionSchema = contract({ paper: { year, session, semester, label }, stems: [{ key, text }], items: [{ number, parent, stem_key, prompt, item_type, marks, options: [{ id, text }], code, code_language, diagram_note, concept_labels: string[], printed_answer }] })`, all strings. Items repeated across overlapping windows are de-duplicated by normalised number. Fallback: a failed window is retried once; if any window still fails, the paper is `failed` with `ai_unavailable` and the student can retry. `past.explain` (the Teacher, `standard`): question and stem fenced; the key is included only for `proposed` or `verified` items, with the caveat for `proposed`; 20 per student per day.

**File ownership.** `packages/core/src/past-paper.ts`; `packages/db/src/repo/past-questions.ts` (paper and item lifecycle; E-006 creates the file, E-005 owns it in wave 2); `packages/learning/src/past-papers/**` (agents, prompts, extract, handler, service, practice, sweep); export lines; prompt-check `cases-past-papers.ts`; `apps/web/src/app/(app)/semester/[moduleId]/papers/**` (list, `[paperId]` review, `practice/[questionId]`), `apps/web/src/lib/past-paper-actions.ts`, one line each in `material-handlers.ts`, `jobs.ts`, `sections.tsx`, `server.ts` (service getters).

**Tests.** core: numbering normalisation table, fingerprint stability (spacing, case, option order), near-duplicate guard (`2x+3` vs `2x+5` are different; an OCR typo is the same); learning with fake gateway: a two-window paper with an item split across the boundary, invalid options dropped, unknown concept label → `needs_tag`, printed answer → evidence, failed window → retry → `failed`, awaiting map → sweep; db: confirm merges own duplicates, edit after confirmation refused when another contribution exists, upload delete scrubs and retires; practice: each status's grading and label, attempt mode and null session, no key in `view`.

**Non-goals.** Cross-student merging and sharing (E-010); finding answers (E-007); diagram images (D-20); handwriting quality checks beyond the existing transcription.

**UI.** Papers list on the module page (section entry), a plain review screen per paper (items in order with status chips, edit form per item, split/merge/delete, Confirm), a practise screen (question, answer form reused from the learning views where possible, result with status label and "Explain"). The designed screen is V-005.

---

### E-006 — Answer status, key evidence and the evidence contract

**Wave 1 · Opus** (the key-status rules are the hardest reasoning in this phase). **Schema owner for wave 1.**

**Objective.** Every question can carry a D-10 key status decided in code from recorded evidence; only questions whose key counts move mastery or appear in the adaptive loop; reports dispute; attempts can exist outside sessions and carry the fields re-grading needs.

**Acceptance.**
1. `resolveKey` implements the table in `12` with the D-15 and D-16 changes, exactly as specified below, and is the only place a status is decided.
2. `recomputeKeyStatus` writes `question.key_status`, `key_rule`, `key_updated_at`, and the current key (`expected_answer` for answers; `rubric` from `toRubric` for marking schemes), and increments `key_version` whenever the pair (status, canonical key) changes. Legacy questions (status null) keep their authored key unless a human verifies a different one.
3. A new "wrong answer" report on any question the student was shown (including a visible past question) disputes it in the same transaction; closing every open wrong-answer report on it (reviewed or dismissed) recomputes it.
4. Mastery counts an attempt only if its outcome counts, its question's tier is not `unverified`, `keyCountsForMastery(status, keyClass)` is true, and it is not voided; it uses `regraded_outcome` when set; a `mock` attempt counts as a transfer item. One exported predicate (`countsAsEvidence`) replaces the copies in `progress.ts` and `notes/service.ts`.
5. Selection in the adaptive loop never serves a question whose key does not count. A module course's session sees its visible, counting past and assignment questions merged into its curriculum; other students' private items never appear.
6. `recordEvidenceAttempt` records an attempt with no session, applies mastery in the same transaction, and refuses a question the student cannot see.
7. The `unverified` notice variant exists: "This answer hasn't been verified yet."

**Data model.**

In `packages/db/src/schema.ts` (existing tables):
- enum `key_status`: `unkeyed`, `proposed`, `verified`, `disputed`.
- enum `attempt_mode`: `session`, `past_paper`, `mock`, `assignment_guided`, `assignment_help`.
- `question` + `key_status key_status NULL`, `key_version integer NOT NULL DEFAULT 0`, `key_rule text NULL`, `key_updated_at timestamptz NULL`; partial index `question_key_status_idx (key_status) WHERE key_status IS NOT NULL`.
- `attempt`: `session_id` becomes NULL-able (FK unchanged, cascade); + `mode attempt_mode NOT NULL DEFAULT 'session'`, `regraded_outcome attempt_outcome NULL`, `regraded_at timestamptz NULL`, `voided_at timestamptz NULL`; check `attempt_session_mode`: `(mode = 'session') = (session_id IS NOT NULL)`; index `attempt_question_idx (question_id, created_at)`.

New file `packages/db/src/schema/past-questions.ts`:
- enums `past_item_type` (`mcq`, `exact_value`, `calculation`, `short_answer`, `essay`, `code`); `key_class` (`computable`, `code`, `closed`, `open`); `past_paper_status` (`awaiting_map`, `extracting`, `review`, `confirmed`, `failed`); `key_evidence_source` (`mark_scheme`, `tool`, `solve`, `ai_review`, `ai_marking_points`, `human`); `key_evidence_verdict` (`proposes`, `approves`, `rejects`, `unsure`, `verify`, `dispute`).
- `past_paper`: `id text PK`; `upload_id text NOT NULL UNIQUE → material_upload.id ON DELETE CASCADE`; `user_id text NOT NULL → user.id ON DELETE CASCADE`; `module_id text NOT NULL → module.id ON DELETE CASCADE`; `year integer NULL` (check 1990–2100); `session text NULL` (≤ 20 chars); `semester module_semester NULL`; `label text NULL` (≤ 80); `status past_paper_status NOT NULL DEFAULT 'extracting'`; `item_count integer NOT NULL DEFAULT 0`; `share_requested boolean NOT NULL DEFAULT false`; `note_code text NULL`; `created_at`, `updated_at`, `confirmed_at timestamptz NULL`; index `(user_id, module_id, created_at)`.
- `question_stem`: `id text PK`; `module_id text NOT NULL → module.id ON DELETE CASCADE`; `text text NOT NULL` (≤ 8,000); `created_at`.
- `past_question`: `question_id text PK → question.id ON DELETE CASCADE`; `module_id text NOT NULL → module.id ON DELETE CASCADE`; `source_kind text NOT NULL` (check in `past_paper`, `assignment`); `item_type past_item_type NOT NULL`; `key_class key_class NOT NULL`; `number text NOT NULL`; `parent_number text NULL`; `stem_id text NULL → question_stem.id ON DELETE SET NULL`; `marks real NULL` (check > 0); `year integer NULL`; `session text NULL`; `paper_label text NULL`; `fingerprint text NOT NULL`; `simhash text NOT NULL`; `number_tokens text NOT NULL`; `needs_diagram boolean NOT NULL DEFAULT false`; `diagram_note text NULL`; `diagram_page integer NULL`; `needs_tag boolean NOT NULL DEFAULT false`; `alias_of text NULL → question.id ON DELETE SET NULL`; `pinned_shared boolean NOT NULL DEFAULT false`; `confirmed_at timestamptz NULL`; `scrubbed_at timestamptz NULL`; `created_at`, `updated_at`; indexes `(module_id, fingerprint)`, `(module_id, confirmed_at)`.
- `past_question_contribution`: `id text PK`; `question_id text NOT NULL → question.id ON DELETE CASCADE`; `user_id text NOT NULL → user.id ON DELETE CASCADE`; `paper_id text NULL → past_paper.id ON DELETE SET NULL`; `upload_id text NULL → material_upload.id ON DELETE SET NULL`; `number text NOT NULL`; `shared_at timestamptz NULL`; `withdrawn_at timestamptz NULL`; `created_at`; unique `(question_id, user_id)`; index `(user_id, question_id)`; partial index `(question_id) WHERE withdrawn_at IS NULL`.
- `question_key_evidence` (append-only; rows are never updated except `withdrawn_at`): `id text PK`; `question_id text NOT NULL → question.id ON DELETE CASCADE`; `key_version integer NOT NULL`; `source key_evidence_source NOT NULL`; `verdict key_evidence_verdict NOT NULL`; `answer text NULL` (≤ 2,000); `marking jsonb NULL` (`MarkingScheme`); `target_key text NULL` (`canonicalKey` of the key a review is about); `provider text NULL`; `model text NULL`; `trace_id text NULL`; `actor_id text NULL → user.id ON DELETE SET NULL`; `actor_role text NULL` (check in `admin`, `teacher`); `upload_id text NULL → material_upload.id ON DELETE SET NULL`; `note text NULL` (≤ 1,000; reviewer or AI-reviewer reason, never student text); `confidence real NULL`; `created_at`; `withdrawn_at timestamptz NULL`; indexes `(question_id, created_at)`, `(upload_id)`.

Student reports are not copied into evidence: `resolveKey` reads open `question_report` rows with reason `wrong_answer`.

**Contracts.**

```ts
// C-1: packages/core/src/key-status.ts
export const KEY_STATUSES = ["unkeyed", "proposed", "verified", "disputed"] as const;
export type KeyStatus = (typeof KEY_STATUSES)[number];
export const PAST_ITEM_TYPES = ["mcq", "exact_value", "calculation", "short_answer", "essay", "code"] as const;
export type PastItemType = (typeof PAST_ITEM_TYPES)[number];
export type KeyClass = "computable" | "code" | "closed" | "open";
export type KeyEvidenceSource = "mark_scheme" | "tool" | "solve" | "ai_review" | "ai_marking_points" | "human";
export type KeyVerdict = "proposes" | "approves" | "rejects" | "unsure" | "verify" | "dispute";
export interface MarkingPoint { id: string; description: string; marks: number }
export interface MarkingScheme { points: MarkingPoint[]; partial_min: number }
export type KeyValue = { kind: "answer"; answer: string } | { kind: "marking"; scheme: MarkingScheme };
export interface KeyEvidence {
  id: string; source: KeyEvidenceSource; verdict: KeyVerdict; value: KeyValue | null;
  target_key: string | null; provider: string | null; model: string | null;
  actor_role: "admin" | "teacher" | null; created_at: string; // ISO
}
export interface KeyResolutionInput {
  keyClass: KeyClass;
  legacy: boolean;                                   // the question's status was null (authored or generated)
  evidence: readonly KeyEvidence[];                  // active rows only
  openWrongAnswerReports: readonly { id: string; created_at: string }[];
  sameAnswer: (a: string, b: string) => boolean;     // the question's own deterministic equivalence
}
export type KeyRule =
  | "human.verify" | "human.dispute" | "report.open" | "legacy"
  | "mark_schemes.disagree"
  | "computable.tool_agreed" | "computable.tool_mark_scheme" | "computable.conflict"
  | "code.sandbox" | "code.conflict"
  | "closed.mark_scheme" | "closed.mark_scheme_contradicted" | "closed.two_solves_reviewed" | "closed.solves_disagree" | "closed.reviewer_rejected"
  | "open.mark_scheme" | "open.mark_scheme_rejected" | "open.ai_only" | "open.ai_rejected"
  | "proposed.single_source" | "unkeyed.no_evidence";
export interface KeyResolution { status: KeyStatus | null; key: KeyValue | null; rule: KeyRule; evidence_ids: string[] }
export function resolveKey(input: KeyResolutionInput): KeyResolution;
export function canonicalKey(v: KeyValue): string;   // stable string; marking points sorted by id
export function toRubric(s: MarkingScheme): Rubric;   // profile "worked_solution", must_include from points
export function keyClassFor(itemType: PastItemType, domain: string, programInQuestion: boolean): KeyClass;
export function legacyKeyClass(answerType: AnswerType): KeyClass; // multiple_choice/exact_value -> closed, code -> code, free_text -> open
export const OPEN_KEYS_COUNT_FOR_MASTERY = false;     // flipped by a reviewed commit after E-017 passes (D-32)
export function keyCountsForMastery(status: KeyStatus | null, keyClass: KeyClass | null): boolean;
export function practiceUse(status: KeyStatus | null): "graded" | "graded_with_caveat" | "ungraded";

// packages/core/src/curriculum.ts: QuestionSchema gains
//   source: z.enum(["authored", "generated", "past_paper", "assignment"]),
//   key_status: KeyStatusSchema.nullable().optional(), key_class: KeyClassSchema.optional()
// packages/core/src/mastery.ts: MasteryAttempt gains key_counts?: boolean (false = never counted);
//   export function countsAsEvidence(a: MasteryAttempt): boolean;

// C-4: packages/db/src/repo/keys.ts
export interface NewKeyEvidence { questionId: string; source: KeyEvidenceSource; verdict: KeyVerdict; value?: KeyValue | null; targetKey?: string | null; provider?: string | null; model?: string | null; traceId?: string | null; actorId?: string | null; actorRole?: "admin" | "teacher" | null; uploadId?: string | null; note?: string | null; confidence?: number | null }
export function addKeyEvidence(db: Db, input: NewKeyEvidence, now: Date): Promise<{ evidenceId: string; resolution: KeyResolution; versionChanged: boolean }>;
export function withdrawKeyEvidence(db: Db, where: { uploadId: string } | { evidenceIds: readonly string[] }, now: Date): Promise<number>; // recomputes each affected question
export function recomputeKeyStatus(db: Db, questionId: string, now: Date): Promise<{ status: KeyStatus | null; version: number; changed: boolean }>;
export function listKeyEvidence(db: Db, questionId: string): Promise<KeyEvidenceRow[]>;
// visibility: packages/db/src/repo/past-questions.ts (E-006 creates the file; E-005 owns it in wave 2)
export function listVisibleExtraQuestions(db: Db, userId: string, curriculumId: string, opts?: { countingOnly?: boolean }): Promise<Question[]>;
export function canSeeQuestion(db: Db, userId: string, questionId: string): Promise<boolean>;

// C-5: packages/learning/src/evidence-attempts.ts
export interface EvidenceAttemptInput { questionId: string; conceptId: string; response: string; outcome: AttemptOutcome; gradedBy: "deterministic" | "llm"; mode: Exclude<AttemptMode, "session">; maxHintLevel: number; working?: WorkingRecord; reasoningQuality?: string }
export function recordEvidenceAttempt(env: Env, userId: string, input: EvidenceAttemptInput): Promise<Result<{ attemptId: string; mastery: MasteryResult }>>;
```

**The rules `resolveKey` implements** (first match wins):

1. **Human.** If any human evidence exists: the latest admin row if there is one, otherwise the latest teacher row. `verify` → `verified` with its value (`human.verify`); `dispute` → `disputed` (`human.dispute`). An open wrong-answer report created after that decision overrides it (go to 2).
2. **Report.** An open wrong-answer report → `disputed` (`report.open`).
3. **Legacy.** `legacy` and no human or report → status null, current key unchanged (`legacy`).
4. **Mark schemes disagree.** Two active mark-scheme values that are not the same → `disputed`.
5. **By class** (MS = the mark-scheme value; T = tool values; S = solve values, ignoring `unsure`; "agree" uses `sameAnswer`, or `canonicalKey` for marking schemes):
   - **computable**: tools disagree with each other → `disputed`; MS and T both present: agree → `verified` (`computable.tool_mark_scheme`), else `disputed` (`computable.conflict`); T present and a solve from a provider different from the tool row's provider agrees → `verified` (`computable.tool_agreed`); T present and only disagreeing solves → `disputed`; otherwise one or more proposals → `proposed` (key = T, else MS, else the first solve); none → `unkeyed`.
   - **code** (the program is in the question): T present: MS disagrees → `disputed` (`code.conflict`), else `verified` (`code.sandbox`). No T (sandbox unavailable): apply the closed rules.
   - **closed** (a tool value counts as a solve with provider `tool`): MS present: a solve or AI review rejecting MS → `disputed` (`closed.mark_scheme_contradicted`); at least one solve row exists (any verdict) → `verified` (`closed.mark_scheme`); else `proposed`. No MS: two solves with different providers that agree, A: the latest review whose `target_key` is `canonicalKey(A)` approves → `verified` (`closed.two_solves_reviewed`), rejects → `disputed` (`closed.reviewer_rejected`), none → `proposed`; solves from at least two providers with no agreeing pair → `disputed` (`closed.solves_disagree`); one solve → `proposed`.
   - **open**: MS (marking scheme) present: a review rejecting it → `disputed` (`open.mark_scheme_rejected`), else `verified` (`open.mark_scheme`). AI marking points: the latest review of them rejects → `unkeyed` (`open.ai_rejected`), else `proposed` (`open.ai_only`). None → `unkeyed`.

`keyCountsForMastery(null, _)` is true; `verified` is true except for class `open` while `OPEN_KEYS_COUNT_FOR_MASTERY` is false; every other status is false. `practiceUse`: `verified` or null → `graded`; `proposed` → `graded_with_caveat`; `unkeyed`, `disputed` → `ungraded`. An alias row (`alias_of`) resolves from its target's evidence and reports.

**AI usage.** None.

**File ownership.** `packages/db/src/schema.ts` (the columns above only), `packages/db/src/schema/past-questions.ts`, `repo/keys.ts`, `repo/past-questions.ts` (visibility helpers only; E-005 owns the file next wave), `repo/attempts.ts` (`listMasteryAttempts` mapping, `recordStandaloneAttempt`), `repo/curriculum.ts` (`loadCurriculum` excludes `past_paper` and `assignment`, maps key fields), `repo/question-reports.ts` (dispute and recompute on submit and decide), `repo/learning.ts` (attempt queries tolerate a null session); `packages/core/src/key-status.ts`, `core/curriculum.ts`, `core/mastery.ts`, `core/selection.ts`, `core/ai-notice.ts`; `packages/learning/src/evidence-attempts.ts`, `learning/src/progress.ts` (use `countsAsEvidence`), `learning/src/notes/service.ts` (same, one line), `learning/src/reports.ts` (accept visible extra questions), `learning/src/service.ts` (`loadCtx` merges `listVisibleExtraQuestions(..., { countingOnly: true })` into the curriculum copy, one function); `apps/web/src/app/(app)/_backend/key-status-badge.tsx`.

**Tests.** core: a table-driven test for every rule and precedence edge (human admin vs teacher in both orders, report after a decision, alias, MS with zero solves, MS with an unsure solve, two solves from one provider, tool vs solve from the tool's own provider, open with rejected AI points, legacy untouched); `keyCountsForMastery` and the open gate; mastery: unverified key excluded, regraded outcome used, voided excluded, mock counted as transfer, hint-5 lockout from a Help answer; selection excludes non-counting keys; db: version bump only on (status, key) change, report → disputed → dismiss → back, upload delete withdraws evidence, `listVisibleExtraQuestions` never returns another student's private item, the session/mode check constraint, migration test that existing attempts become `session` mode; learning: `recordEvidenceAttempt` refuses an invisible question and applies mastery atomically.

**Non-goals.** Producing evidence (E-005, E-007, E-008); re-grading (E-009); sharing (E-010); any UI beyond the badge.

**UI.** `KeyStatusBadge` (text plus symbol: "Verified", "Proposed", "No answer yet", "Disputed") and the `unverified` notice line; used by E-005, E-008 and the frontend later.

---

### E-007 — Background key resolution

**Wave 2 · Sonnet.** Depends on E-004 (jobs, handlers) and E-006 (rules, evidence).

**Objective.** Confirmed past and assignment items gather evidence automatically: mark schemes, the maths tool, the code sandbox, two independent solves on different providers, marking points for open items, and the AI key reviewer, all within a per-module budget.

**Acceptance.**
1. A `mark_scheme` upload linked to one of the student's papers (D-22) is extracted and each matched item gets `mark_scheme` evidence (an answer, or marking points with marks); an MCQ answer that is not one of the item's options is dropped and counted as unmatched. The upload page reports matched and unmatched numbers. Deleting the mark scheme withdraws its evidence.
2. A sweep every 10 minutes enqueues `keys.resolve` for confirmed items that are `unkeyed` or `proposed`, not `needs_diagram`, with fewer than 3 runs and eligible now; new mark-scheme evidence or a closed report makes an item eligible immediately.
3. Per class, one run does: **code** (program in the question) → run it in the sandbox (C platform checks as E-018) → `tool` evidence; **computable** → `key.formalizer` writes a SymPy program, run with `sympy: true` → `tool` evidence carrying the formalizer's provider and model, then one solve avoiding that provider; **closed** → solve A on the `verifier` tier, solve B on the `standard` tier avoiding A's provider, and when they agree the `key_reviewer` reviews that answer; **open** without a mark scheme → `key.marking_points` then a review of them; open with a mark scheme → a review of the mark scheme. Each result is written through `addKeyEvidence`, so status follows the E-006 rules.
4. Two solves that came back from the same provider (after failover) are both recorded; the rules simply do not treat them as a pair.
5. Budgets (D-33) are enforced before each call; an exhausted module reschedules its jobs for the next UTC day. A model or sandbox failure records nothing, retries with backoff, and after 3 runs the item waits 24 hours.
6. The gateway can avoid targets: a call with `avoid: [{ provider }]` skips them; if none remain it fails with `no_targets` and no evidence is written.

**Data model** (new file `packages/db/src/schema/key-jobs.ts`):
- `key_job_state`: `question_id text PK → question.id ON DELETE CASCADE`; `runs integer NOT NULL DEFAULT 0`; `last_run_at timestamptz NULL`; `next_eligible_at timestamptz NOT NULL DEFAULT now()`; `last_outcome text NULL` (code).
- `key_spend`: `module_id text → module.id ON DELETE CASCADE`; `day date`; `calls integer NOT NULL DEFAULT 0`; `tokens integer NOT NULL DEFAULT 0`; PK `(module_id, day)`.
- `mark_scheme_link`: `upload_id text PK → material_upload.id ON DELETE CASCADE`; `paper_id text NOT NULL → past_paper.id ON DELETE CASCADE`; `user_id text NOT NULL → user.id ON DELETE CASCADE`; `status text NOT NULL` (`pending`, `matched`, `failed`); `matched integer NOT NULL DEFAULT 0`; `unmatched jsonb NOT NULL DEFAULT '[]'` (numbers only); `created_at`.

**Contracts.**

```ts
// C-6: packages/ai/src/gateway.ts
export interface CallInput<T> { /* existing fields */ avoid?: readonly { provider: string; model?: string }[] }
// C-6: packages/learning/src/env.ts
export interface AgentCall<S> { /* existing fields */ avoid?: readonly { provider: string; model?: string }[] }
export function runAgentWithRun<S extends z.ZodType<{ confidence: number }>>(env: Env, scope: Scope, call: AgentCall<S>): Promise<{ output: z.output<S>; run: { provider: string; model: string; traceId: string } } | null>;
// packages/learning/src/keys/pipeline.ts
export function resolveQuestionKey(deps: KeyDeps, questionId: string): Promise<{ calls: number; evidence: number; outcome: "done" | "budget" | "skipped" }>;
export function linkMarkScheme(deps: KeyDeps, userId: string, uploadId: string, paperId: string): Promise<Result<null>>;
```

**AI usage** (all inputs fenced; none sees another source's answer; none sees provider names):
- `key.solve`, `verifier` tier (A) and `standard` tier with `avoid` (B). Inputs: question, stem, options (fenced). Output `contract({ answer: string, unsure: boolean, working: string })`; MCQ answers are option ids.
- `key.formalizer`, `standard`. Input: question and stem. Output `contract({ program: string, unsure: boolean })`; the program must print only the final answer; run with the T-002 sandbox (SymPy), 10 s.
- `key.marking_points`, `standard`. Input: question, stem, marks. Output `contract({ points: [{ description, marks }], partial_min: number })`; code checks 1 to 8 points and that marks sum to the item's marks when known.
- `key_reviewer`, `reasoning`. Inputs: question, stem, options, the proposed key or marking points, and up to 3 passages of the triggering contributor's module notes mapped to the item's concepts (`fenceNotes`). Output `contract({ verdict: "approve" | "reject" | "unsure", reason: string /* ≤ 500 */ })`. It is one source and never verifies alone (enforced by the rules).
- `markscheme.extract`, `standard`. Input: mark-scheme text (fenced) and the paper's item numbers. Output `contract({ items: [{ number, answer, marking_points: [{ description, marks }] }] })`.
Fallbacks: null output → no evidence; `unsure` → `unsure` evidence (counts as "a solve has run" for mark-scheme items, never as agreement).

**File ownership.** `packages/ai/src/gateway.ts` and `gateway.test.ts`; `packages/learning/src/env.ts`; `packages/learning/src/keys/**`; `packages/db/src/schema/key-jobs.ts`, `repo/key-jobs.ts`; export lines; prompt-check `cases-keys.ts`; `apps/web/src/app/(app)/semester/[moduleId]/_backend/mark-scheme-link.tsx`, `apps/web/src/lib/key-actions.ts`, one line each in `material-handlers.ts` and `jobs.ts`.

**Tests.** gateway: `avoid` skips a provider, falls through to the next, `no_targets` when all are avoided, health tracking unchanged; learning with a scripted fake gateway and fake runners: each class end to end (verified, proposed, disputed outcomes come from E-006 rules), solves landing on one provider, sandbox unavailable → closed path, budget exhaustion reschedules, retries and the 24-hour wait, mark-scheme matching with a wrong MCQ letter and unmatched numbers, deleting the mark scheme withdraws evidence; db: `key_spend` increments are atomic under concurrency (`test:pg`).

**Non-goals.** Human review (E-008); re-grading (E-009); matching a mark scheme to papers of other students; OCR improvement.

**UI.** On a mark-scheme upload: "Which past paper is this for?" select, then matched and unmatched counts. Plain.

---

### E-008 — Teacher role and key review queue

**Wave 3 · Sonnet.** Depends on E-006, E-007.

**Objective.** Admins grant scoped teacher roles; admins and teachers review `proposed` and `disputed` keys with all evidence side by side, sorted by students affected; decisions are logged as evidence and admins can override teachers.

**Acceptance.**
1. An admin grants the teacher role to an existing account by email with an institution and optional module codes, and can revoke it. Every grant and revoke is recorded (who, when).
2. `/admin/keys` is open to admins and active teachers only (404 for everyone else; `/admin` stays admin-only). A teacher sees only modules in scope (D-31); legacy questions disputed by reports are admin-only.
3. The queue lists `proposed` and `disputed` items: module code, item number and year, status, the first 200 characters of the prompt, students affected (distinct students with attempts plus distinct contributors), last evidence time; sorted by students affected, then oldest.
4. The detail view shows the question with stem and options, the current key and rule, every evidence row (source label such as "Mark scheme", "Maths checker", "Solver 1", "Solver 2", "AI reviewer", "Teacher", "Admin"; answer or marking points; note; time; withdrawn rows struck through), and open reports' reasons and notes with no reporter identity, no uploader identity.
5. Actions: **Verify** (choose an option, type an answer, or edit marking points; optional "I hold the mark scheme" which sets `pinned_shared`), **Keep disputed** (with a note), **Retire** (admin only, reuses Q-003 retire), **Clear human decisions** (admin only: withdraws earlier human rows so the automatic rules apply again). Verify and Keep disputed write `human` evidence and close the item's open wrong-answer reports as `reviewed`; the page says "Affected students' attempts will be re-marked".
6. Every action re-checks the reviewer's role and scope on the server.

**Data model** (new file `packages/db/src/schema/roles.ts`):
- `user_role`: `id text PK`; `user_id text NOT NULL → user.id ON DELETE CASCADE`; `role text NOT NULL` (check = `teacher`); `institution text NOT NULL`; `module_codes jsonb NULL` (string array; null = every code at the institution); `granted_by text NOT NULL` (admin email); `granted_at timestamptz NOT NULL DEFAULT now()`; `revoked_at timestamptz NULL`; `revoked_by text NULL`; partial unique index `(user_id) WHERE revoked_at IS NULL`.

**Contracts.**

```ts
// C-12: packages/core/src/reviewer-scope.ts
export type Reviewer = { kind: "admin"; userId: string; email: string } | { kind: "teacher"; userId: string; institution: string; moduleCodes: readonly string[] | null };
export function canReviewModule(r: Reviewer, m: { institution: string; code: string } | null): boolean; // null module = legacy question: admin only
export const canRetire = (r: Reviewer): boolean => r.kind === "admin"; // likewise canClear, canGrant
// packages/db/src/repo/review-queue.ts
export function listKeyReviewQueue(db: Db, scope: { kind: "all" } | { kind: "scoped"; institution: string; moduleCodes: readonly string[] | null }, page: { limit: number; offset: number }): Promise<KeyQueueItem[]>;
export function getKeyReviewItem(db: Db, questionId: string): Promise<KeyReviewItem | null>;
// packages/learning/src/keys/review.ts
export function decideKey(deps: { db: Db; now: () => Date }, reviewer: Reviewer, questionId: string, decision: { kind: "verify"; value: KeyValue; holdsMarkScheme: boolean; note?: string } | { kind: "dispute"; note: string } | { kind: "clear" }): Promise<Result<{ status: KeyStatus | null }>>;
```

**AI usage.** None (the AI reviewer's notes from E-007 are displayed).

**File ownership.** `packages/core/src/reviewer-scope.ts`; `packages/db/src/schema/roles.ts`, `repo/roles.ts`, `repo/review-queue.ts`; `packages/learning/src/keys/review.ts` (new file in E-007's folder; E-007 has merged); `apps/web/src/lib/reviewer.ts`; `apps/web/src/app/(app)/admin/keys/**`, `apps/web/src/app/(app)/admin/teachers/**`; one link line in `settings/page.tsx` for teachers.

**Tests.** core scope table; db queue ordering and scope filtering, no identity columns in the queue or detail shapes; learning: teacher verify then admin dispute (admin wins), admin verify then teacher dispute (admin still wins), clear, retire refused for teachers, out-of-scope refused; web: 404 for a non-reviewer, teacher cannot open `/admin`.

**Non-goals.** Teacher class management or locking Guided mode; email notifications; editing question text from the queue.

**UI.** Plain list and detail pages and a teachers page. The designed reviewer screen is V-010.

---

### E-009 — Re-grading and mastery recomputation

**Wave 3 · Opus.** Depends on E-004 (jobs), E-006 (columns, key version).

**Objective.** When a key becomes verified, changes, or a question is retired, every attempt on it is re-graded or voided, mastery is recomputed from the corrected evidence by appending events, and affected students are told.

**Acceptance.**
1. A sweep every minute finds questions whose `key_version` is greater than their `regraded_version` (or that are retired with unvoided attempts) and enqueues `keys.regrade` (dedupe by question).
2. For each attempt on the question (all students), with the current key: `verified` or `proposed` keys → deterministic re-grade (with the maths checker), or for open keys the rubric Evaluator in the attempt's original grading mode; `unkeyed` or `disputed` → no change. A changed outcome sets `regraded_outcome` and `regraded_at` and appends an `attempt_regrade` row; the original `outcome` is never edited. Retired → `voided_at` on every attempt, logged.
3. For each affected student and concept, `replayMastery` over the corrected attempts gives the state they should have; if it differs from the stored state, one `mastery_event` is appended (`regrade.key_corrected` or `regrade.question_retired`, listing the changed attempts) and the record and next review are updated in the same transaction, which locks the record row (`FOR UPDATE`).
4. Each affected student gets one notice per question: "We corrected the answer to a question you attempted (MTH101 2022 Q1a). Your progress on Complex numbers changed from Developing to Proficient." (or "did not change"). Notices show on the dashboard until dismissed.
5. Free-text re-grades are capped at 100 Evaluator calls per job run; the job continues from a cursor in its payload. A failed Evaluator call leaves that attempt unchanged and retries the job.
6. Running the job twice changes nothing the second time (idempotent); `regraded_version` is set only after all attempts are processed.

**Data model** (new file `packages/db/src/schema/regrade.ts`):
- `attempt_regrade` (append-only): `id text PK`; `attempt_id text NOT NULL → attempt.id ON DELETE CASCADE`; `user_id text NOT NULL → user.id ON DELETE CASCADE`; `question_id text NOT NULL → question.id ON DELETE CASCADE`; `key_version integer NOT NULL`; `from_outcome attempt_outcome NOT NULL`; `to_outcome attempt_outcome NULL` (null when voided); `reason text NOT NULL` (check in `key_changed`, `retired`); `created_at`; index `(question_id, key_version)`.
- `question_regrade_state`: `question_id text PK → question.id ON DELETE CASCADE`; `regraded_version integer NOT NULL`; `voided boolean NOT NULL DEFAULT false`; `updated_at`.
- `student_notice`: `id text PK`; `user_id text NOT NULL → user.id ON DELETE CASCADE`; `kind text NOT NULL` (`key_corrected`, `question_retired`); `question_id text NULL → question.id ON DELETE SET NULL`; `concept_id text NULL → concept.id ON DELETE SET NULL`; `payload jsonb NOT NULL` (labels and states only); `created_at`; `read_at timestamptz NULL`; index `(user_id, read_at, created_at)`.

**Contracts.**

```ts
// C-11: packages/core/src/regrade.ts
export function replayMastery(attempts: readonly MasteryAttempt[], taught: boolean): { state: MasteryState; rule: string; evidence: string[] };
// folds computeMastery over each prefix of the time-ordered attempts, starting from UNKNOWN
export function correctionEvent(current: MasteryState, replayed: ReturnType<typeof replayMastery>, reason: "key_corrected" | "question_retired", changedAttemptIds: readonly string[]): MasteryEvent | null;
// packages/db/src/repo/regrade.ts
export function listRegradeTargets(db: Db, limit: number): Promise<{ questionId: string; keyVersion: number; retired: boolean }[]>;
export function listAttemptsForRegrade(db: Db, questionId: string, afterId: string | null, limit: number): Promise<RegradeAttemptRow[]>;
export function applyAttemptRegrade(db: Db, input: { attemptId: string; to: AttemptOutcome | null; keyVersion: number; reason: "key_changed" | "retired" }, now: Date): Promise<boolean>;
export function applyMasteryCorrection(db: Db, userId: string, conceptId: string, event: MasteryEvent, nextReviewAt: Date | null, now: Date): Promise<void>;
export function listUnreadNotices(db: Db, userId: string, limit: number): Promise<StudentNoticeRow[]>; // and markNoticesRead
```

**AI usage.** Only the existing `evaluator` role (`standard`, escalation `reasoning`) for open-key re-grades, with the same prompt and fences as live grading. Fallback: attempt unchanged, job retried.

**File ownership.** `packages/core/src/regrade.ts`; `packages/db/src/schema/regrade.ts`, `repo/regrade.ts`; `packages/learning/src/regrade/**`; export lines; `apps/web/src/app/(app)/dashboard/_backend/notices.tsx` and one line in the dashboard page; one line in `jobs.ts`.

**Tests.** core: replay equals live incremental computation on recorded histories (property-style over the existing mastery fixtures), a corrected key lowering PROFICIENT to DEVELOPING, raising DEVELOPING to PROFICIENT, MASTERED kept when the delayed review still holds, REGRESSED histories; learning: unkeyed attempts graded when verified, verified key changed, retirement voids, two concepts and two students, idempotent rerun, cursor continuation, Evaluator failure; db: concurrent live attempt and correction on real Postgres do not lose either event.

**Non-goals.** Recomputing anything other than mastery and next review (notes, flags); email or push notifications.

**UI.** Dashboard notices (list, dismiss). Plain.

---

### E-010 — Opt-in sharing of past questions

**Wave 3 · Sonnet.** Depends on E-005, E-006.

**Objective.** A student can share the questions from a past paper with students taking the same module code at the same institution; shared items carry no identity, merge by fingerprint and combine evidence; withdrawal follows `12` section 5.

**Acceptance.**
1. The past-paper page has a toggle, off by default: "Share these questions with other students taking {code} at {institution}." It can be changed at any time. Notes, mark schemes and assignments have no such option (assignment items are never shared).
2. Turning it on stamps `shared_at` on the paper's contributions and merges each confirmed item with a shared item of the same module by `sameQuestion` (D-21): the contribution moves to the surviving row; the old row is deleted if it has no attempts, otherwise it becomes an alias (`alias_of`). Evidence rows are copied to the survivor with a note "merged".
3. A shared item is visible to every student enrolled in the module; nothing about who shared it is shown or returned by any query a student can reach.
4. Turning it off removes the student's contributions from shared rows: if a row is still shared by someone else (or `pinned_shared`), the student gets a private copy (new question row with their contribution and the evidence from their own uploads), their attempts stay on the shared row; their mark-scheme evidence is withdrawn from the shared row. If nobody else shares it, the row simply becomes private again.
5. Merging and withdrawal are transactional and recompute key status of every touched row.

**Data model.** No new tables (E-006 defined `shared_at`, `share_requested`, `alias_of`, `pinned_shared`).

**Contracts.** `packages/learning/src/past-papers/sharing.ts`: `setPaperSharing(env, userId, paperId, on: boolean): Promise<Result<{ merged: number; split: number }>>`; db functions added to `repo/past-questions.ts`.

**AI usage.** None.

**File ownership.** `packages/learning/src/past-papers/sharing.ts` and edits to `past-papers/service.ts` (confirm path calls sharing when `share_requested`); `packages/db/src/repo/past-questions.ts`; `apps/web/src/app/(app)/semester/[moduleId]/papers/_backend/share-toggle.tsx` and one line in the paper page.

**Tests.** Two students with the same paper: private items never merge; both share → one row, combined evidence, both see it; a third enrolled student sees it; one withdraws → private copy, attempts preserved, evidence withdrawn; withdraw with a `pinned_shared` row; no query used by student pages returns `user_id` of contributors (assert on shapes).

**Non-goals.** Sharing across institutions or codes; moderation of shared text beyond the review queue.

**UI.** The toggle and one line of explanation. Part of V-005 later.

---

### E-011 — Exam blueprint and priority

**Wave 3 · Sonnet.** Depends on E-004, E-005. **Owns `next-action.ts` in wave 3.**

**Objective.** Per concept: how often it appears, total marks, styles and recency, computed from the module's visible confirmed past questions and the syllabus; a priority from D-23 feeds the next-action policy in module courses and is shown on the module page.

**Acceptance.**
1. `computeBlueprint` over the last 5 papers (by year; unknown years last): marks split evenly across an item's concepts; basis `marks` when at least half the items have marks (missing marks take the paper's average), else `count`; with no papers, basis `syllabus_only` and uniform weights. Weights follow D-23 and sum to 1.
2. In a module course, when the policy would `advance`, it picks the ready concept with the highest `studyPriority` (ties: curriculum order). Prerequisite checks, teaching, practice and reviews keep their order. Topic courses are unchanged.
3. The module page shows "Most tested, from N past papers": the top 5 concepts with mark share (one decimal), papers appeared in, last year, the student's mastery badge, and a "Practise" button that starts a module session on that concept. With no papers it says so and shows nothing invented.
4. Nothing is stored; the blueprint is computed per request (bounded by the module's items).

**Data model.** None.

**Contracts.**

```ts
// C-10: packages/core/src/blueprint.ts
export interface BlueprintItem { questionId: string; conceptIds: readonly string[]; marks: number | null; itemType: PastItemType; year: number | null; paperKey: string }
export interface ConceptBlueprint { conceptId: string; papers: number; appearances: number; totalMarks: number; markShare: number; styles: Partial<Record<PastItemType, number>>; lastYear: number | null; weight: number }
export function computeBlueprint(items: readonly BlueprintItem[], conceptIds: readonly string[], opts?: { recentPapers?: number }): { concepts: ConceptBlueprint[]; papers: number; basis: "marks" | "count" | "syllabus_only" };
export const MASTERY_ESTIMATE: Readonly<Record<MasteryState, number>>; // D-23
export function studyPriority(weight: number, state: MasteryState): number; // weight * (1 - MASTERY_ESTIMATE[state])
// packages/core/src/next-action.ts: NextActionInput gains priorities?: Readonly<Record<string, number>>
// packages/learning/src/blueprint.ts: moduleBlueprint(db, userId, moduleId) -> computeBlueprint over visible confirmed items
```

**AI usage.** None.

**File ownership.** `packages/core/src/blueprint.ts`, `core/next-action.ts`; `packages/learning/src/blueprint.ts`, `learning/src/progress.ts` (`recommend` passes priorities for module courses); `apps/web/src/app/(app)/semester/[moduleId]/_backend/most-tested.tsx`, one line in `sections.tsx`.

**Tests.** core: worked examples for each basis, split marks, unknown years, weight sum, priority table; next-action: advance picks by priority, ties, unchanged without priorities; learning: only visible confirmed items count; another student's private paper does not change my blueprint.

**Non-goals.** Readiness (E-015); exam dates (E-020); predicting the next paper.

**UI.** The "Most tested" section. The designed module page is V-011.

---

### E-012 — Notes grounded in the student's materials

**Wave 2 · Sonnet.** Depends on E-004.

**Objective.** N-001 notes cite the student's own uploads first ("Week 4 notes, p. 3"); a module summary sheet and a revision sheet per outline topic; the AI notice in page and exports.

**Acceptance.**
1. New PDF uploads record the page range of each chunk; DOCX and transcribed uploads record none and are cited as "<file>, passage N".
2. Building a note retrieves up to 6 of the student's chunks for the concept (those mapped to it, then full-text search on its name), sends them numbered and fenced, and the note's key ideas and worked example may cite `[n]`. Code keeps only citations whose number was sent and stores them with file name and page range. A note with no uploads behaves exactly as today.
3. `StudyNoteContent` gains `citations: { n: number; uploadId: string; fileName: string; pageFrom: number | null; pageTo: number | null }[]` (schema version 2); version-1 notes still render.
4. A student can build a module summary sheet (whole module) and a revision sheet per outline topic; both are grounded the same way, leak-checked against the keys of module questions the student has not answered (`scrubNote`), limited by the existing notes daily limit, cached with a grounded hash, and exported to Markdown with the AI notice footer.
5. Deleting an upload removes its citations from stored notes on next read (the grounded hash changes).

**Data model.**
- `material_chunk_page` (new file `packages/db/src/schema/material-pages.ts`): `chunk_id text PK → material_chunk.id ON DELETE CASCADE`; `page_from integer NOT NULL`; `page_to integer NOT NULL` (check `page_to >= page_from`).
- `module_sheet` (same file): `id text PK`; `user_id text NOT NULL → user.id ON DELETE CASCADE`; `module_id text NOT NULL → module.id ON DELETE CASCADE`; `kind text NOT NULL` (check in `summary`, `revision`); `outline_topic integer NULL` (null for `summary`); `content jsonb NOT NULL`; `grounded_hash text NOT NULL`; `trace_id text NULL`; `created_at`, `updated_at`; unique `(user_id, module_id, kind, coalesce(outline_topic, 0))`.

**Contracts.** `extractPdf` returns `pages: { page: number; text: string }[]` in addition to `text`; `chunkText` accepts page offsets and returns `pageFrom`/`pageTo` per chunk. `packages/learning/src/notes/grounding.ts`: `groundingFor(env, userId, conceptIds, query): Promise<{ hits: NoteHit[]; refs: Citation[] }>`. `packages/learning/src/notes/sheets.ts`: `createModuleSheetService(...)` with `getSheet`, `buildSheet`, `exportSheet`.

**AI usage.** The existing `teacher.notes` role (`standard`) through `groundedNotesPrompt` (the N-001 prompt plus the numbered passages) (fenced `uploaded-notes`) and a rule to cite only by number. New `notes.sheet`, `standard`: inputs module title, the concepts of the topic (or all, capped at 30) with descriptions, up to 10 numbered passages; output `contract({ title, sections: [{ heading, points: [{ text, cite: number[] }] }], self_check: string[] })`, capped sizes. Fallback: a stored fallback sheet built in code from concept descriptions (no citations), retried on next request, as N-001 does.

**File ownership.** `packages/learning/src/materials/extract.ts`, `materials/chunk.ts`, `materials/service.ts` (writing page rows only); `packages/learning/src/notes/**` (including a new `notes/prompts.ts` holding `groundedNotesPrompt` and the sheet prompt; the notes service switches to it, and `prompts.ts` is not edited); `packages/core/src/study-note.ts`; `packages/db/src/schema/material-pages.ts`, `repo/material-pages.ts`, `repo/module-sheets.ts`; export lines; `apps/web/src/app/(app)/semester/[moduleId]/notes/**`, the citation rendering in `courses/[courseId]/concepts/[conceptId]/_backend/citations.tsx` with one line in that page.

**Tests.** extraction page ranges on the existing PDF fixtures; chunking keeps page ranges across boundaries; invalid citation numbers removed; note without uploads unchanged (snapshot of the prompt input); sheet leak check; fallback sheet; v1 note renders; export footer present.

**Non-goals.** Citing other students' material; quoting long passages (excerpts stay short); module-wide notes generated automatically.

**UI.** Citations under a note's ideas ("Week 4 notes, p. 3", opens the student's own file); module notes page with Build buttons and the sheets. Plain.

---

### E-013 — Assignment modes (Guided and Help)

**Wave 3 · Sonnet.** Depends on E-005 (C-8, C-9), E-006, E-007.

**Objective.** A student adds an assignment (upload or typed questions) to a module, works each question in Guided (default) or Help, with the mode remembered per assignment and evidence recorded under D-11 and D-28.

**Acceptance.**
1. An `assignment` upload, or a typed question list, creates an assignment whose items are private question rows (`source 'assignment'`, never shared) extracted with C-8 and confirmed by the student like a paper. E-007 keys them the same way.
2. The Guided/Help toggle defaults to Guided and is stored on the assignment. Switching to Help shows one line: "Help shows a full worked solution. It's recorded as assisted, so it won't raise your mastery."
3. **Guided**: hint ladder levels 1 to 4 (never the answer; leak-checked when a key exists, conceptual hints without a key otherwise), working check (T-010 for maths, a sandbox run for code showing output and errors), draft feedback (rubric Evaluator against marking points when the key is `proposed` or `verified`; otherwise free feedback with no grade), and Submit, which records a C-5 attempt in mode `assignment_guided` with `max_hint_level` = hints used. It counts only if the item's key counts.
4. **Help**: a worked solution, step by step, with the final answer checked against a `verified` key (regenerated once on mismatch, else shown with "not verified"). Viewing sets `help_viewed_at`; a later Submit on that item is recorded in mode `assignment_help` at hint level 5. Then "Try a similar question alone" opens C-9 on an unseen verified module question of the same concept (or says none exists yet and offers a module session on that concept).
5. Per student per day: 60 Guided model calls, 10 Help solutions.
6. The data leaves room for a teacher lock (`mode_locked_by`), unused.

**Data model** (new file `packages/db/src/schema/assignments.ts`):
- enum `assignment_mode`: `guided`, `help`.
- `assignment`: `id text PK`; `user_id text NOT NULL → user.id ON DELETE CASCADE`; `module_id text NOT NULL → module.id ON DELETE CASCADE`; `upload_id text NULL → material_upload.id ON DELETE SET NULL`; `title text NOT NULL` (≤ 120); `due_at timestamptz NULL`; `mode assignment_mode NOT NULL DEFAULT 'guided'`; `mode_locked_by text NULL`; `status text NOT NULL DEFAULT 'review'` (`review`, `ready`); `created_at`, `updated_at`; index `(user_id, module_id, created_at)`.
- `assignment_item`: `id text PK`; `assignment_id text NOT NULL → assignment.id ON DELETE CASCADE`; `position integer NOT NULL`; `question_id text NOT NULL → question.id ON DELETE RESTRICT`; `hints_used integer NOT NULL DEFAULT 0` (check 0–4); `help_viewed_at timestamptz NULL`; `last_attempt_id text NULL → attempt.id ON DELETE SET NULL`; `created_at`; unique `(assignment_id, position)`.

**Contracts.** `packages/learning/src/assignments/service.ts`: `createAssignmentService(...)` with `create`, `confirm`, `setMode`, `hint`, `checkWorking`, `draftFeedback`, `submit`, `workedSolution`, `similarQuestion`.

**AI usage.** `assignment.hint`: levels 1–2 `fast`, 3–4 `standard` (routing policy), the existing hint prompt with the key when known, a key-free conceptual variant otherwise; leak check. `assignment.draft_feedback`, `standard`: question and draft fenced; output `contract({ strengths: string[], gaps: string[], next_step: string })`; never the answer (leak check when a key exists). `assignment.worked_solution`, `standard`: question fenced; output `contract({ steps: string[], final_answer: string })`. Rubric grading uses the existing `evaluator`. Fallbacks: hint → the authored or generic ladder text; feedback → "Feedback isn't available right now"; solution → error with retry; nothing is recorded on failure.

**File ownership.** `packages/db/src/schema/assignments.ts`, `repo/assignments.ts`; `packages/learning/src/assignments/**`; export lines; prompt-check `cases-assignments.ts`; `apps/web/src/app/(app)/semester/[moduleId]/assignments/**`, one line each in `material-handlers.ts`, `sections.tsx`, `server.ts`.

**Tests.** Mode default and persistence; Guided attempt counts only with a counting key; Help answer stored at level 5 and lockout applies; similar question selection excludes seen and unverified; hint leak blocked; daily limits; assignment items never visible to another student and never shared.

**Non-goals.** Submitting work to a lecturer; plagiarism checks; teacher lock enforcement.

**UI.** Assignment list, assignment page with the toggle, Guided panel, Help panel. The designed screen is V-006.

---

### E-015 — Mock exams

**Wave 4 · Sonnet.** Depends on E-011 (C-10), E-006, E-005 (C-9 grading pieces), E-009 (re-grade covers mock attempts unchanged).

**Objective.** A timed mock built to the blueprint from verified questions only, with no hints or tutor, marked to keys or marking points, ending with readiness per topic and a study plan; results count as transfer evidence.

**Acceptance.**
1. Starting a mock for a module needs at least 10 visible, counting, servable items (not `needs_diagram`; open items only while `OPEN_KEYS_COUNT_FOR_MASTERY` is true); otherwise "Not enough verified questions yet: N of 10" with counts by status.
2. Up to 40 items are allocated per concept by exam weight (largest remainder), unseen first, then least recently seen; duration 67.5 s per item, rounded up to the minute (D-27). The selection and the blueprint snapshot are stored.
3. During the mock the student can answer, change answers, flag and move between items; answers are saved per item. There is no hint, tutor, explanation or feedback. Requests after `deadline_at` are refused and the mock is submitted with what was saved; an abandoned mock is submitted by a sweep after its deadline.
4. Marking: deterministic for keyed items, the rubric Evaluator in `exam` mode for open items. Each answered item becomes a C-5 attempt in mode `mock` (hint level 0; counts as transfer by D-18). Unanswered items record nothing.
5. Results: score and percentage, time used, readiness per concept (D-27) and overall (weight-averaged), and a plan: the top 3 concepts by `studyPriority` after the mock with suggested sessions = ceil((1 − readiness) × 4), plus "another mock in N days" (half the days to the exam when E-020 knows it, else 7). All computed in code.

**Data model** (new file `packages/db/src/schema/mocks.ts`):
- enum `mock_status`: `in_progress`, `submitted`.
- `mock_exam`: `id text PK`; `user_id text NOT NULL → user.id ON DELETE CASCADE`; `module_id text NOT NULL → module.id ON DELETE CASCADE`; `status mock_status NOT NULL DEFAULT 'in_progress'`; `item_count integer NOT NULL`; `duration_sec integer NOT NULL`; `started_at timestamptz NOT NULL`; `deadline_at timestamptz NOT NULL`; `submitted_at timestamptz NULL`; `score real NULL`; `max_score real NULL`; `blueprint jsonb NOT NULL`; `result jsonb NULL` (readiness and plan); partial unique index `(user_id, module_id) WHERE status = 'in_progress'`.
- `mock_exam_item`: `mock_id text → mock_exam.id ON DELETE CASCADE`; `position integer`; `question_id text NOT NULL → question.id ON DELETE RESTRICT`; `concept_id text NOT NULL → concept.id ON DELETE RESTRICT`; `marks real NOT NULL`; `response text NULL` (≤ 4,000); `flagged boolean NOT NULL DEFAULT false`; `answered_at timestamptz NULL`; `attempt_id text NULL → attempt.id ON DELETE SET NULL`; PK `(mock_id, position)`.

**Contracts.** `packages/core/src/mock.ts`: `allocateMock(weights, available, n)`, `readiness(conceptResults, mastery)`, `mockPlan(...)`. `packages/learning/src/mocks/service.ts`: `createMockService(...)` with `start`, `view`, `saveAnswer`, `toggleFlag`, `submit`, `results`.

**AI usage.** Only the existing `evaluator` (exam mode) for open items after submission. Fallback: the item is recorded `insufficient_evidence` and shown "could not be marked".

**File ownership.** `packages/core/src/mock.ts`; `packages/db/src/schema/mocks.ts`, `repo/mocks.ts`; `packages/learning/src/mocks/**`; export lines; `apps/web/src/app/(app)/semester/[moduleId]/mock/**` (no tutor or hint components imported); one line each in `sections.tsx` and `jobs.ts`.

**Tests.** Allocation by weight with scarce concepts; fewer than 10 items refused; deadline enforcement and auto-submit; no hint endpoint reachable from a mock; marking and attempts in mode `mock`; readiness and plan worked examples; a re-graded mock attempt flows through E-009.

**Non-goals.** Proctoring; negative marking; question randomisation inside an item.

**UI.** Plain start page, one-question-at-a-time screen with a timer and question grid, results page. Designed screens: V-007, V-008, V-009.

---

### E-016 — New domains and statistics

**Wave 2 · Sonnet.**

**Objective.** `communication`, `computing` and `social_studies` domains and statistics guidance under `math` exist in code and in the benchmark, each disabled in production until its G-009 rows pass; LAG-CSC103 is taught in C; LAG-CYB105 (SPSS) keys are recomputed in the sandbox.

**Acceptance.**
1. `DOMAINS` gains the three domains; the planner schema and prompt classify them; `GenerationContextSchema.domain` accepts them; `draftProblems` treats them as factual (MCQ and short exact answers; no numeric-only rule).
2. `DEFAULT_GENERATION_LIMITS.enabledDomains` is unchanged. `GENERATION_EXTRA_DOMAINS` (comma list, validated against `DOMAINS`, ignored when `NODE_ENV=production`) adds domains for pilots.
3. Factual domains use a module's fact cards (`fact_card.syllabus_code = "<INSTITUTION>:<CODE>"`) through the grounded path when cards exist, else examiner plus solve (D-25). A CLI imports fact cards from a reviewed text file.
4. Statistics: planner and template-author guidance for descriptive statistics (location, dispersion, partition, skewness, kurtosis, index numbers, rates); SPSS-style questions carry a dataset and a `run_code` program using `statistics` and `mpmath`, verified like other quantitative drafts (program and solve agree).
5. The benchmark gains at least 8 requests per new domain (pilot topics from COS101, GST111, GST112, CYB106) and 8 statistics requests (STA111, LAG-CYB105), plus refusals; the benchmark report can be filtered by domain.
6. LAG-CSC103 module questions are C: the module topic passed to the examiner names C, and a test asserts generated code drafts for it carry `run_language: "c"`.

**Data model.** None.

**AI usage.** Existing roles; prompt changes only (planner domain guidance; examiner and template author statistics guidance). Budgets unchanged.

**File ownership.** `packages/core/src/generation.ts`, `core/curriculum.ts` (`GenerationContextSchema` only); `packages/learning/src/agents.ts` (`PlannerSchema` enum only), `learning/src/prompts.ts` (`plannerPrompt`, `examinerPrompt`, `templateAuthorPrompt` guidance only), `learning/src/generation.ts` (limits and env override only), `learning/src/benchmark.ts`, `learning/src/fact-cards-cli.ts`; `packages/content/src/generation-benchmark.ts`; `.env.example` (`GENERATION_EXTRA_DOMAINS`; E-016 owns it in wave 2).

**Tests.** Domain gate with and without the env override (ignored in production); fake-provider generation in each new domain; grounded path chosen when cards exist; statistics draft verified by running and solving; benchmark filter; prompt-check fake run green.

**Non-goals.** Enabling any new domain in production (human step); writing fact cards.

**UI.** None.

---

### E-017 — Rubric grading against human marks

**Wave 1 · Sonnet.**

**Objective.** A harness that compares the rubric Evaluator's grades with human marks on GST111 and other open questions, computes the D-32 metrics, and writes a report for `EVAL_SUMMARY.md`; complete and tested with fake providers.

**Acceptance.**
1. Input: a CSV per question set (`question_id, rubric_json, prompt, answer, human_outcome, human_criteria_json?, marker_id`) loaded and validated; a synthetic fixture set (clearly labelled synthetic, 12 answers to 3 GST111-style questions) for tests only.
2. The runner grades each answer through the production `gradeFreeText` path (same prompts, fences, escalation and `exam` mode for past-paper items), recording outcome and per-criterion verdicts.
3. Metrics: outcome agreement, quadratic-weighted kappa over (incorrect, partially_correct, correct), false-correct rate, per-criterion agreement where human criteria exist, insufficient-evidence rate, and inter-marker agreement when two markers marked the same answer. Pass/fail per D-32.
4. `bun run --cwd packages/learning eval:rubric <csv...>` writes a dated Markdown and JSON report under `benchmark-results/` and prints the pass/fail line; `--fake` runs on the fake provider.
5. `EVAL_SUMMARY.md` gets a section "E-017 rubric grading vs human marks: not yet run" describing how to run it and the bar.

**Data model.** None.

**AI usage.** The existing `evaluator` role only.

**File ownership.** `packages/learning/src/rubric-eval/**`, `packages/learning/package.json` (script line), `packages/content/src/rubric-eval-fixtures.ts` (synthetic) and its export line, `docs/EVAL_SUMMARY.md` (the new section only).

**Tests.** Metrics on hand-computed examples (kappa, edge cases with one class); CSV validation errors; runner with a scripted fake gateway including an escalation and an insufficient-evidence case; report shape.

**Non-goals.** Collecting real answers or marks; changing the Evaluator; flipping `OPEN_KEYS_COUNT_FOR_MASTERY`.

**UI.** None.

---

### E-019 — Prerequisites across modules

**Wave 2 · Sonnet.** Depends on E-004. **Owns `next-action.ts`, `selection.ts` (if needed), `service.ts` and `types.ts` in wave 2.**

**Objective.** Concept-level prerequisite links between modules (for example MTH102 integration → PHY102 Gauss's law), used by the next-action policy and the post-diagnostic recommendation, so a gap is taught from the module it belongs to.

**Acceptance.**
1. Module-level prerequisite pairs from `12` are seeded (`MTH101→MTH102`, `MTH102→PHY102`, `PHY101→PHY102`, `STA111→LAG-CYB105`, `COS101→COS102`, `LAG-CSC103→CSC106`, `COS102→CSC106`, `COS101→CSC104`, `COS101→CYB106`); pairs whose modules are not seeded yet are kept in content and applied when they are.
2. When both modules of a pair have maps, a `module.link` job asks the linker for concept links; code keeps links whose ids exist in the right maps, with confidence ≥ 0.6, at most 3 prerequisites per concept, and no cycle in the combined graph; links are shared.
3. In a module course, if a target concept's cross-module prerequisite is UNKNOWN, INTRODUCED or REGRESSED for the student, the policy returns `prerequisite_check` with that concept and its module; the session view offers "Go to MTH102: Integration first" (starts a module session there via C-7) and "Continue here anyway". Only in-module prerequisites are checked by the diagnostic itself; after the diagnostic, the same rule decides the recommendation.
4. Topic courses and modules without links behave exactly as before.

**Data model** (new file `packages/db/src/schema/module-links.ts`):
- `module_prerequisite`: `module_id text → module.id ON DELETE CASCADE`; `prerequisite_module_id text → module.id ON DELETE CASCADE`; PK both; check they differ.
- `cross_concept_prerequisite`: `concept_id text → concept.id ON DELETE CASCADE`; `prerequisite_concept_id text → concept.id ON DELETE CASCADE`; `source text NOT NULL` (check in `linker`, `human`); `confidence real NULL`; `created_at`; PK both; index `(prerequisite_concept_id)`.

**Contracts.** `NextActionInput` gains `externalPrerequisites?: Readonly<Record<string, readonly { conceptId: string; moduleId: string }[]>>`; `NextAction` gains `module_id?: string` (set only for an external prerequisite); `Route` in `progress.ts` gains `{ kind: "external"; conceptId: string; moduleId: string }`; `SessionView` recommendation exposes `moduleId` and the module code for the button.

**AI usage.** `module.linker`, `reasoning` tier. Inputs: both modules' code and title, and their concepts as labelled lists `a1..`, `b1..` with names and descriptions (public, fenced anyway). Output `contract({ links: [{ concept: string /* b-label */, prerequisite: string /* a-label */, confidence: number }] })`. Budget 2 calls per pair. Fallback: no links, retried when either map changes.

**File ownership.** `packages/core/src/next-action.ts`; `packages/learning/src/progress.ts`, `learning/src/service.ts` (routing of the external recommendation only), `learning/src/types.ts`, `learning/src/view.ts` (recommendation fields), `learning/src/modules/links.ts`; `packages/db/src/schema/module-links.ts`, `repo/module-links.ts`; `packages/content/src/unilag-cs-100l.ts` (`modulePrerequisites` export) and `db/src/seed.ts` (one line); one line in `jobs.ts`; `apps/web/src/app/(app)/learn/[sessionId]/views/_backend/external-prerequisite.tsx` and one line in the view that shows recommendations.

**Tests.** core: external prerequisite weak → `prerequisite_check` with module, strong → unchanged, in-module prerequisite still first; linker validation (unknown ids, cycles, cap, low confidence); learning: recommendation routes to the other module, "continue anyway" keeps the session; topic course unchanged (existing tests untouched).

**Non-goals.** Teaching another module's concept inside the current session; human editing of links (the `human` source is reserved).

**UI.** The two-button recommendation card. Plain.

---

### E-020 — Semester plan

**Wave 4 · Sonnet.** Depends on E-004, E-011 (C-10).

**Objective.** Exam dates per module (from a `timetable` upload or typed), and a study priority across the semester from the blueprint, weakness, credit units and how close the exam is, computed in code and shown on the home screen.

**Acceptance.**
1. A `timetable` upload is read by `timetable.extract`; entries whose code matches an enrolled module at the same institution (case and spaces ignored; `LAG-` prefix optional) are proposed; the student confirms or edits each date. A date with no time is 09:00 Africa/Lagos. Dates can also be typed per module.
2. `semesterPlan` ranks (module, concept) pairs by `studyPriority(weight, state) × (units ?? 2) / 3 × urgency`, where urgency is 1 / (1 + days/7) for an exam `days` days away (0 days = 1), 0.35 with no date, and the pair is excluded once the exam has passed.
3. The home screen shows a "Start here" card with a reason built in code, for example "STA111 exam in 9 days, 3 units. Index numbers comes up often and you're weak on it. Start here." ("comes up often" only when the weight is at least 1.5 / number of concepts; "you're weak on it" for UNKNOWN, INTRODUCED, REGRESSED, DEVELOPING). The button starts that module session. With no enrolment, no card.
4. Upcoming exams are listed on the semester screen with days left.

**Data model** (new file `packages/db/src/schema/exams.ts`):
- `module_exam`: `id text PK`; `user_id text NOT NULL → user.id ON DELETE CASCADE`; `module_id text NOT NULL → module.id ON DELETE CASCADE`; `exam_at timestamptz NOT NULL`; `format text NULL` (≤ 40, e.g. `CBT`); `source text NOT NULL` (check in `timetable`, `manual`); `upload_id text NULL → material_upload.id ON DELETE SET NULL`; `confirmed_at timestamptz NULL` (only confirmed rows are used); `created_at`, `updated_at`; unique `(user_id, module_id)`.

**Contracts.** `packages/core/src/semester-plan.ts`: `semesterPlan(modules: ModulePlanInput[], now: Date): { startHere: PlanPick | null; ranked: PlanPick[] }`, `planReason(pick): string`.

**AI usage.** `timetable.extract`, `fast` tier: timetable text fenced; output `contract({ entries: [{ code, date /* YYYY-MM-DD */, time /* HH:MM or "" */, venue, format }] })`. Code validates dates (within 365 days) and codes. Fallback: "We couldn't read this timetable; add your exam dates below."

**File ownership.** `packages/core/src/semester-plan.ts`; `packages/db/src/schema/exams.ts`, `repo/exams.ts`; `packages/learning/src/semester/**`; export lines; `apps/web/src/app/(app)/dashboard/_backend/start-here.tsx` and one line in the dashboard page; `apps/web/src/app/(app)/semester/_backend/exams.tsx` and one line in the semester page; one line in `material-handlers.ts`.

**Tests.** Priority worked examples (the STA111 example from `12` reproduced), passed exams excluded, no-date urgency, reason wording; timetable code matching and date validation; only confirmed dates used.

**Non-goals.** Calendar sync; reminders.

**UI.** Start-here card, exam list, a date form. Designed screens: V-007 (Exams), V-011 (Today and course page).

---

### E-021 — CSC106 in Python and C

**Wave 4 · Sonnet.** Second semester. Depends on E-004.

**Objective.** In modules taught in two languages, the student picks a language; code questions exist in both; algorithm trace questions are language-neutral and verified against a reference implementation.

**Acceptance.**
1. A module language list is seeded (`CSC106 → python, c`; `LAG-CSC103 → c`; `COS102 → python`); a two-language module asks the student to choose on first study and lets them change it.
2. Concept question generation in a two-language module runs the examiner once per language for code questions; questions are tagged `python`, `c` or `neutral` (trace questions in pseudo-code, keyed by a Python reference program through the existing `run_code` path).
3. Selection serves the student's language and `neutral` questions only.

**Data model** (new file `packages/db/src/schema/languages.ts`): `module_language` (`module_id text → module.id ON DELETE CASCADE`, `language code_language`, `position integer`, PK both); `module_language_choice` (`user_id → user.id ON DELETE CASCADE`, `module_id → module.id ON DELETE CASCADE`, `language code_language NOT NULL`, `updated_at`, PK both); `question_language_tag` (`question_id text PK → question.id ON DELETE CASCADE`, `tag text NOT NULL` check in `python`, `c`, `neutral`).

**AI usage.** Existing examiner and solver with a `language` parameter in the examiner prompt.

**File ownership.** `packages/learning/src/prompts.ts` (`examinerPrompt` language parameter only), `learning/src/generation.ts`, `learning/src/modules/**` (language choice), `packages/core/src/selection.ts` (language filter); the new schema file and repo; `packages/content/src/unilag-cs-100l.ts` (language lists); UI component for the choice.

**Tests.** Both languages generated and tagged; selection filter; neutral trace question verified by its reference program; single-language modules unchanged.

**Non-goals.** Seeding CSC106 itself (needs confirmed units and the full outline).

**UI.** A language choice on the module page. Plain.

---

### E-022 — CSC104 web: SQL, JavaScript, HTML, CSS, PHP

**Wave 5 · Sonnet.** Second semester. **Schema owner for wave 5.**

**Objective.** SQL questions run in SQLite inside the sandbox; JavaScript questions run in their own sandbox under the G-010 limits; HTML, CSS and PHP questions are keyed by grounding and agreement.

**Acceptance.**
1. `code_language` gains `sql` and `javascript` (schema enum, core `CodeLanguageSchema`, examiner `run_language`).
2. SQL programs (`{ language: "sql", source, files: { "schema.sql": ..., "data.sql": ... } }`) run through Python's `sqlite3` in Pyodide; output is rows in a canonical text form (tab-separated, header row, `NULL` for null, rows in query order). The sqlite3 Pyodide package is fetched and hash-pinned like the SymPy wheels (T-011).
3. JavaScript runs in QuickJS (WebAssembly, exact-pinned) in a child process under the same permission model, empty environment, timeout and output cap; only `console.log` is provided.
4. `createCodeRunner` routes the new languages; when a runner is missing, drafts fall back to the independent solve as for C.
5. HTML, CSS, PHP and DOM questions are factual or predict-the-result items keyed by fact cards or solve agreement (group C), never executed.
6. `check:sandbox-package` covers the new runners.

**Data model.** `packages/db/src/schema.ts`: `code_language` enum + `sql`, `javascript`.

**File ownership.** `packages/db/src/schema.ts` (enum), `packages/core/src/curriculum.ts` (`CodeLanguageSchema`), `packages/learning/src/sandbox-sql.ts`, `learning/src/sandbox-js.ts`, `learning/src/code-runner.ts`, `learning/src/agents.ts` (`run_language` enum), `learning/src/prompts.ts` (examiner guidance), `learning/scripts/fetch-pyodide-wheels.ts`, `apps/web/next.config.ts` and `scripts/check-sandbox-package.ts`.

**Tests.** As for E-018: features, containment (loops, floods, memory), isolation, start failures, routing and fallbacks, canonical SQL output.

**Non-goals.** Running PHP or a web server; rendering HTML.

**UI.** The code editor already supports a language label; no new screen.

---

## 6. Execution schedule

### Waves

| Wave | Tasks (parallel) | Model | Schema owner (`schema.ts`) | Starts after |
|---|---|---|---|---|
| 0 | Architect prep (section 4) | Architect | — | now |
| 1 | **E-006**, E-004, E-017 | Opus, Sonnet, Sonnet | E-006 | wave 0 |
| 2 | E-005, E-007, E-012, E-016, E-019 | Sonnet ×5 | none needed | E-006 and E-004 merged |
| 3 | E-008, **E-009**, E-010, E-011, E-013 | Sonnet, Opus, Sonnet, Sonnet, Sonnet | none needed | E-005 and E-007 merged; E-011 also waits for E-019 (it takes over `next-action.ts` and `progress.ts`) |
| 4 | E-015, E-020, E-021 | Sonnet ×3 | none needed | E-011 merged (E-015 also E-009) |
| 5 | E-022 | Sonnet | E-022 | E-021 merged |

Frontend follow-ups (section 7) start as soon as their backend task merges; they never block a backend wave.

### Merge order within a wave

1. **Wave 1:** E-006 → E-004 → E-017. E-006 first because it changes existing tables and core types the others compile against; E-004 rebases on it (expected conflicts: export lines only).
2. **Wave 2:** E-016 → E-005 → E-007 → E-012 → E-019. E-016 first (core domain types); E-005 before E-007 so E-007's mark-scheme matching tests run against real extracted papers in CI; E-019 last because it touches `service.ts`, `types.ts` and `view.ts`.
3. **Wave 3:** E-008 → E-010 → E-013 → E-011 → E-009. E-009 last so its re-grade tests cover the decisions (E-008), merges (E-010) and assignment attempts (E-013) that change keys.
4. **Wave 4:** E-020 → E-015 → E-021.

### Hot files: who owns them in each wave

| File | Wave 1 | Wave 2 | Wave 3 | Wave 4 | Wave 5 |
|---|---|---|---|---|---|
| `packages/db/src/schema.ts` | E-006 | — | — | — | E-022 |
| `packages/core/src/curriculum.ts` | E-006 | E-016 (`GenerationContextSchema`) | — | — | E-022 |
| `packages/core/src/mastery.ts` | E-006 | — | — | — | — |
| `packages/core/src/selection.ts` | E-006 | E-019 (only if needed) | — | E-021 | — |
| `packages/core/src/next-action.ts` | — | E-019 | E-011 | — | — |
| `packages/core/src/generation.ts` | — | E-016 | — | — | — |
| `packages/learning/src/service.ts` | E-006 (`loadCtx`) | E-019 | — | — | — |
| `packages/learning/src/types.ts`, `view.ts` | — | E-019 | — | — | — |
| `packages/learning/src/progress.ts` | E-006 | E-019 | E-011 | — | — |
| `packages/learning/src/generation.ts` | E-004 (export) | E-016 | — | E-021 | — |
| `packages/learning/src/prompts.ts` | — | E-016 | — | E-021 | E-022 |
| `packages/learning/src/agents.ts` | — | E-016 | — | — | E-022 |
| `packages/learning/src/env.ts`, `packages/ai/**` | — | E-007 | — | — | — |
| `packages/learning/src/materials/service.ts` | E-004 | E-012 | — | — | — |
| `packages/learning/src/materials/extract.ts`, `chunk.ts` | — | E-012 | — | — | — |
| `packages/learning/src/notes/**` | E-006 (one line) | E-012 | — | — | — |
| `packages/db/src/repo/past-questions.ts` | E-006 | E-005 | E-010 | — | — |
| `packages/db/src/repo/attempts.ts`, `curriculum.ts`, `question-reports.ts` | E-006 | — | — | — | — |
| `packages/content/src/unilag-cs-100l.ts` | — | E-019 | — | E-021 | — |
| `.env.example` | E-004 | E-016 | — | — | — |
| `apps/web/src/lib/server.ts` | E-004 | export-style lines only (E-005, E-007, E-012) | lines only | lines only | — |
| `apps/web/next.config.ts` | — | — | — | — | E-022 |

Registries (`material-handlers.ts`, `jobs.ts`, `sections.tsx`, `prompt-check/cases.ts`, package `index.ts` files) take one line per task in any wave.

### Recommended models

- **Opus:** E-006 (key-status rules, precedence and their tests), E-009 (re-grading, replay and concurrency), all V-tasks (frontend).
- **Sonnet:** every other backend task.
- The Architect reviews E-006, E-007, E-009 and E-010 as P0 (they decide what counts as evidence and what is shared).

---

## 7. Frontend follow-ups (after the backend merges)

Built by frontend agents (Opus) from `docs/design/semester-redesign/`, under the rules of `13_FRONTEND_REDESIGN.md` (buttons, no fake data, phone first, accessibility). Each replaces the plain `_backend/` UI of its backend task; behaviour does not change.

| ID | Screen (design file) | Needs merged | Scope |
|---|---|---|---|
| V-005 | Past paper (`PastPaper.dc.html`) | E-005, E-006, E-010 | Paper list, "Check the split" review, status counts and chips, item rows with Practise, share toggle |
| V-006 | Assignment (`Assignment.dc.html`) | E-013 | Guided/Help segmented toggle with the Help line, hint ladder, code and working check, worked solution, "Now try a similar one alone" |
| V-007 | Exams (`Exams.dc.html`) | E-015, E-020 | Next exam card, per-module readiness and "Start mock", "Update timetable" |
| V-008 | Mock CBT live (`MockLive.dc.html`) | E-015 | Timer, question, options, flag, question grid, submit; no tutor or hints |
| V-009 | Mock results (`MockExam.dc.html`) | E-015 | Score, readiness by topic, plan, "Review missed" |
| V-010 | Reviewer evidence view (`ReviewQueue.dc.html`) | E-008 | Queue sorted by students affected, evidence side by side, Verify / Keep disputed / Retire, Teachers tab |
| V-011 | Today "Start here" and course page "Most tested" and readiness (`Main.dc.html`, `Module.dc.html`) | E-011, E-020 (readiness after E-015) | Start-here card, exam line, most tested list, readiness |

---

## 8. What cannot be finished without people or real providers

Every task above is complete and tested with the fake gateway, fake runners and synthetic fixtures. These steps remain, and each names who does it.

| Item | Blocked on | Exact human step |
|---|---|---|
| Real model ids (Q-001) | OpenRouter targets are placeholders | Run the `MODEL_SELECTION_RUNBOOK.md` benchmark with real keys and replace the `TODO-*` ids in `packages/ai/src/default-config.ts`. Until then "different providers" for E-007 means CleanAPIs (verifier tier) and Gemini (standard tier), which works today. |
| Real-model prompt run (Q-002) for the new roles | Provider keys | Run `bun run check:prompts` (all targets) after waves 2 to 4; the new roles are `module.planner`, `past_paper.extract`, `markscheme.extract`, `key.solve`, `key.formalizer`, `key.marking_points`, `key_reviewer`, `module.linker`, `notes.sheet`, `timetable.extract`, `assignment.*`. Fix prompts that fail. |
| E-016 domain enablement | G-009 is awaiting human review | Run `bench:generation` filtered to `communication`, `computing`, `social_studies` and statistics with real keys; a person reviews the flagged rows plus a random 30 per domain (`review:sheets`); if they pass, add the domain to `DEFAULT_GENERATION_LIMITS.enabledDomains` in a reviewed commit. |
| E-017 rubric comparison | Real answers and human marks | Collect at least 60 GST111 (and other open) answers to at least 6 questions with consent, marked by two lecturers or teaching assistants against the marking points; run `eval:rubric`; record the result in `EVAL_SUMMARY.md`; if it passes D-32, flip `OPEN_KEYS_COUNT_FOR_MASTERY` to `true` in a reviewed commit. |
| Fact cards for factual modules | Course material and a reviewer | A person writes or approves fact cards for COS101, GST111, CYB106, GST112 from the lecturers' material and imports them with the E-016 CLI. |
| Pilot papers and mark schemes | The class Drive | Upload real past papers and mark schemes for MTH101, LAG-CSC103, COS101 and GST111; a person checks extraction accuracy on 4 papers (item split, numbers, options) and records it in the logbook before the rest of the first semester. |
| Human key decisions | Reviewers | The admin grants teacher roles to real staff (E-008) and works the queue; disputed items stay out of grading until then. |
| Second-semester units, compulsory/elective status, CSC106 full outline, PHY107 and PHY108 outlines | The department | Confirm and add them to `packages/content/src/unilag-cs-100l.ts`, then `db:seed`. E-021 and E-022 are built against fixtures until then. |
| Remaining first-semester modules (STA111, PHY101, PHY107, LAG-CYB105) | Pilot results | After the four pilots pass, build their maps; PHY107 needs an outline first. |
| Background jobs in production | Deployment access | Set `JOBS_SECRET` and configure a platform cron to `POST /api/jobs/tick` every minute with it. |
| Production migrations | Database access | Apply the new migrations (renumbered at merge) before deploying each wave. |
| MVP gate (O-011) | Architect and owner | `START_HERE.md` says not to grow the system before the core loop passes evaluation; the owner decides whether waves 3 to 5 wait for O-011. |

Things this plan deliberately leaves for later: diagram cropping (D-20), teacher class locks for Guided mode, rebuilding a module map after students have attempts, notifications outside the app, and second-semester content.
