# Tutorio developer handoff

For: the developer taking over the remaining build.
Written: 25 November 2026.
Branch: `claude/eloquent-noether-03p3mw`. Every finished task is merged and pushed there. Do not work on `main`.

Read this file top to bottom before you start. Each section ends with what "done" looks like. If something here disagrees with the code, the code wins: tell the project owner and fix this file.

---

## 1. What Tutorio is, in one minute

Tutorio is an adaptive AI tutor. The current target is **UNILAG Computer Science, 100 level**, first semester first. Students:

1. pick their courses (modules)
2. upload their own notes, course outlines and past papers
3. get taught from those materials
4. practise past questions whose answers have been checked
5. prepare for exams

The rule that shapes most of the code:

- **AI models only produce evidence. Code decides.** Code alone decides whether an answer key is trusted, what a student has mastered, and what they should do next.
- **Only "verified" answer keys can change a student's mastery.** Anything else is practice only, and is labelled "This answer hasn't been verified yet".

---

## 2. Where things stand

**15 of 34 planned tasks are merged (about 44%).** The full test suite is green on the branch:
- ai: 30 pass
- core: 439 pass
- content: 97 pass
- db: 146 pass
- web: 250 pass
- learning: 588 pass

Typecheck and lint are also clean.

### Merged

| Task | What it is | Merged (UTC) |
|---|---|---|
| E-002 | University modules, UNILAG first-semester seed, "My semester" page | 22 Nov 21:00 |
| E-018 | C programs run in a sandbox (for LAG-CSC103) | 22 Nov 21:36 |
| E-003 | Upload types (past paper, notes, mark scheme…) and a materials page per course | 22 Nov 21:49 |
| E-014 | "Tutorio is an AI and can make mistakes" notice, "Report a mistake" | 22 Nov 21:50 |
| V-001 | Design system (buttons), tab bar, landing and sign-up pages | 23 Nov 12:31 |
| V-004 | Me page, admin review queue | 23 Nov 16:32 |
| V-002 | Today, My semester, course page, upload screens | 23 Nov 16:40 |
| E-006 | Answer status (verified / proposed / disputed / unkeyed) and evidence | 23 Nov 21:18 |
| V-003 | Study session, tutor chat, report sheet, study notes screens | 23 Nov 21:37 |
| E-004 | Course topic maps from outlines; background job queue | 23 Nov 21:41 |
| E-017 | Harness to test AI essay marking against human marks (needs real data) | 23 Nov 21:47 |
| E-005 | Past-paper question extraction, review and practice | 24 Nov 02:57 |
| E-016 | New subject areas (off in production until reviewed), statistics, fact cards | 24 Nov 03:18 |
| E-007 | Background answer checking (tools, two AI solves, AI review, mark schemes) | 24 Nov 07:20 |

### Not done yet

- **Backend (12):** E-008, E-009, E-010, E-011, E-012, E-013, E-015, E-019, E-020, E-021, E-022, E-023.
- **Frontend screens (7):** V-005 to V-011.
- **E-012** was started and stopped before any commit. Start it fresh.

---

## 3. Documents you must know

All are in `docs/`. You don't need to read them all on day one. Read them when the task in front of you needs them.

| File | What it is | When to read |
|---|---|---|
| `CLAUDE.md` (repo root) | Project rules (short) | Now |
| `docs/12_MATERIALS_AND_EXAM_PREP.md` | The product plan for this phase | Now |
| `docs/14_PHASE_3G_BUILD_PLAN.md` | **The spec for every remaining backend task**: data models, function signatures, file ownership, decisions D-12 to D-33 | Before each backend task |
| `docs/13_FRONTEND_REDESIGN.md` | Rules for the frontend screens | Before each V-task |
| `docs/design/semester-redesign/*.dc.html` | Reference designs for every screen (open them in a browser as a picture, don't copy their code) | Before each V-task |
| `docs/02_SYSTEM_ARCHITECTURE.md` | Architecture decisions D-1 to D-35 | When a decision is mentioned |
| `docs/08_EXECUTION_PLAN.md` | Every task ID with a one-paragraph description | When you mark a task done |
| `docs/TASK_BOARD.json` | Machine-readable task status | When you mark a task done |
| `docs/15_LOCAL_HANDOFF.md` | Short version of this file, with notes per task | Optional |

In `docs/14_PHASE_3G_BUILD_PLAN.md`, read the boxed **"Architect update"** notes at the top of section 3 first. They record changes made after the plan was written.

---

## 4. Set up your machine (do this once)

### 4.1 Install

1. Install **Bun 1.3 or newer** (https://bun.sh).
2. Install **Node.js 22+**. The code sandbox runs in a Node child process.
3. Install **PostgreSQL 16** locally, or have a Neon database.
4. Clone and switch to the branch:

   ```bash
   git clone <repo-url> tutorio
   cd tutorio
   git checkout claude/eloquent-noether-03p3mw
   bun install
   ```

   `bun install` also downloads and hash-checks the Python maths wheels (SymPy, mpmath). If that step fails, re-run it; the build refuses to start without them.

### 4.2 Environment file

Copy the template and fill it in:

```bash
cp .env.example .env.local
```

| Variable | What to put | Required for |
|---|---|---|
| `DATABASE_URL` | `postgres://USER:PASS@localhost:5432/tutorio` | Everything except fake mode |
| `BETTER_AUTH_SECRET` | A long random string (`openssl rand -hex 32`) | Sign-in |
| `BETTER_AUTH_URL` | `http://localhost:3000` | Sign-in |
| `OPENROUTER_API_KEY`, `GEMINI_API_KEY` | Real keys, or leave empty to use fake mode | Real AI calls |
| `CLEANAPIS_API_KEY` | Key for the CleanAPIs provider (the "verifier" tier used for independent solves) | Real AI calls |
| `ADMIN_EMAILS` | Your own email, **after** you have created that account | `/admin` |
| `JOBS_SECRET` | A long random string | Background jobs via `/api/jobs/tick` |
| `GENERATION_EXTRA_DOMAINS` | Leave empty. Set `communication,computing,social_studies` only to test those domains locally. | Optional |
| Storage (`STORAGE_DRIVER`, `AWS_*`) | Leave empty locally (files go to `.data/uploads`) | Production only |

Never commit `.env.local`.

### 4.3 Database

```bash
createdb tutorio
bun run --cwd packages/db db:migrate
bun run --cwd packages/db db:seed
```

The seed loads the hand-written recursion course and the eight UNILAG first-semester modules.

### 4.4 Run the app

```bash
bun run --cwd apps/web dev
```

Open http://localhost:3000.

**Fake mode (no keys, no database).** This is the easiest way to click through the app:

```bash
TUTORIO_E2E_FAKE=1 DATABASE_URL= bun run --cwd apps/web dev
```

Fake mode uses an in-memory database and scripted AI replies. It never runs in production.

**Background jobs locally.** Most background work also starts on its own right after the page that asked for it. To force a run:

```bash
curl -X POST -H "x-jobs-secret: $JOBS_SECRET" http://localhost:3000/api/jobs/tick
```

### 4.5 Check that everything works

Run these from the repo root. All four must pass before you start any task:

```bash
bun run typecheck
bun run lint
bun run test
bun run --cwd apps/web build
```

`bun run test` takes about 15 minutes; the `learning` package alone is about 11. To test one package while you work:

```bash
bun run --filter @tutorio/learning test
```

Or test one file:

```bash
cd packages/learning && bun test src/keys
```

**Done when:** all four commands pass on a fresh checkout.

---

## 5. How to do one task (follow this every time)

### Step 1: Pick the next task

Use the order in section 6. Never run more than two tasks at the same time.

### Step 2: Make a branch for it

Work on a short-lived branch off the integration branch (a git worktree is ideal if you run two at once):

```bash
git checkout claude/eloquent-noether-03p3mw
git pull
git checkout -b task/e008
```

To run two tasks side by side, use one worktree per task:

```bash
git worktree add ../tutorio-e008 -b task/e008 claude/eloquent-noether-03p3mw
```

Run `bun install` inside each new worktree.

### Step 3: Read the spec

Open `docs/14_PHASE_3G_BUILD_PLAN.md`:
1. the "Architect update" notes at the top of section 3
2. section 1 (rules for every task)
3. the section for your task
4. section 6 (which files your task may edit)

Read the notes for your task in section 7 of this file.

**Only edit the files your task owns.** If the spec is wrong or unclear, don't guess. Write down the question, decide with the project owner, and record the answer as the next decision number (D-36 onward) in `docs/02_SYSTEM_ARCHITECTURE.md`.

### Step 4: Build it

Follow these rules. Reviews have caught every one of them being broken:

1. **AI produces evidence, code decides.** Never let a model's output directly set key status, mastery, priority or the next step.
2. **All text from students, uploads or earlier model output goes to a model only through `fence()`** (`packages/learning/src/materials/prompts.ts`). Never paste it into a prompt directly.
3. **Never write a vendor model name** (like a specific model ID) anywhere except `packages/ai/src/default-config.ts`. Code asks for a tier: `fast`, `standard`, `reasoning` or `verifier`.
4. **New database tables go in a new file** `packages/db/src/schema/<area>.ts`. Don't add them to `schema.ts` unless section 6 of docs/14 names your task as the schema owner.
5. **Make a migration** with `bun run --cwd packages/db db:generate --name <task-id>` (for example `--name e008_reviewers`). Never edit an old migration.
6. **Shared "registry" files take one line per task:**
   - `apps/web/src/lib/material-handlers.ts`
   - `apps/web/src/lib/jobs.ts`
   - `apps/web/src/app/(app)/semester/[moduleId]/_backend/sections.tsx`
   - `packages/learning/src/prompt-check/cases.ts`
   - the `index.ts` export files in each package
7. **Backend tasks put their UI in `_backend/` component files**, using the existing button classes:
   - `btn btn-primary`, `btn btn-secondary`, `btn btn-quiet`, `btn btn-danger`
   - `row-link`, `highlight-card`

   Don't add rules to `globals.css`. The polished screens are the V-tasks.
8. **Every model call goes through `runAgent` or `runAgentWithRun`** (`packages/learning/src/env.ts`) under a budget. A failed call must change nothing.
9. **Logs and stored AI runs hold ids and counts, never student text.**
10. **Commit small and often**, with conventional messages: `feat:`, `fix:`, `test:`, `docs:`.

### Step 5: Test it

Every task needs all of these:

- [ ] Unit tests for every rule and every failure path, using the fake provider (`packages/learning/src/fake-ai.ts`) or a scripted gateway. Look at `packages/learning/src/keys/test-gateway.ts` for an example.
- [ ] `bun run typecheck`, `bun run lint`, `bun run test` all pass.
- [ ] **If you touched the database**, run your db tests against a real Postgres, not just the in-memory one. In-memory PGlite has already hidden one real bug.

  ```bash
  cd packages/db
  TEST_DATABASE_URL=postgres://USER:PASS@localhost:5432/postgres bun test --timeout 60000 src/<your-test-files>
  ```

- [ ] **If you touched a screen**, check it in a browser at 320px, 390px and 1280px wide, in light and dark mode:
  - no sideways scrolling
  - text contrast at least 4.5:1
  - every action is a button (no plain text links for actions)
  - every tap target at least 44px tall

### Step 6: Merge it

```bash
git checkout claude/eloquent-noether-03p3mw
git pull
git merge --no-ff task/e008
```

Then work through this list:

1. **Merge conflicts in registry files:** keep both sides.
2. **Migration number clash** (two tasks made the same migration number):
   - delete your task's new `.sql` file and its `meta/NNNN_snapshot.json`
   - keep the integration branch's `meta/_journal.json`
   - run `bun run --cwd packages/db db:generate --name <task-id>` again
   - if the old SQL had a hand-written comment at the top, paste it back
3. **Run typecheck even if the merge looked clean.** Two tasks once added functions with the same name, and only typecheck caught it.
4. Run the four checks from section 4.5.
5. **Update the docs in the same commit:**
   - `docs/TASK_BOARD.json`: set the task's `"status"` to `"done"`, or `"awaiting_human_review"` if it needs a person.
   - `docs/08_EXECUTION_PLAN.md`: add one "Done: …" sentence to the end of that task's paragraph.
   - `CLAUDE.md` says these two files must always match. Check they do:

     ```bash
     python3 -c "import json,re;b=json.load(open('docs/TASK_BOARD.json'));i={t['id'] for t in b['tasks']};p=set(re.findall(r'^### ([A-Z]-\d{3})',open('docs/08_EXECUTION_PLAN.md').read(),re.M));print('mismatch:',i^p)"
     ```

     It must print `mismatch: set()`.
   - Any new decision goes in `docs/02_SYSTEM_ARCHITECTURE.md`.
6. Push:

   ```bash
   git push origin claude/eloquent-noether-03p3mw
   ```

**Done when:** the task is merged, all checks pass on the integration branch, the two task files are updated together, and it's pushed.

---

## 6. Order of work

Do the steps in order. The two tasks in a step can run at the same time.

| Step | Task | Wait for | Effort | Spec in docs/14 |
|---|---|---|---|---|
| 1 | **E-012** Notes grounded in the student's uploads | nothing | Medium | §E-012 |
| 1 | **E-019** Prerequisites across modules | nothing | Medium | §E-019 |
| 2 | **E-008** Teacher role and answer-review queue | nothing | Medium | §E-008 |
| 2 | **E-010** Opt-in sharing of past questions ⚠ high risk | nothing | Medium | §E-010 |
| 3 | **E-013** Assignment modes (Guided / Help) | nothing | Medium | §E-013 |
| 3 | **E-011** Exam blueprint and study priority | E-019 | Medium | §E-011 |
| 4 | **E-009** Re-marking when an answer key changes ⚠ high risk | E-008, E-010, E-013 | Large | §E-009 |
| 4 | **E-023** Small follow-ups from E-006 | nothing | Small | docs/08 §E-023 |
| 5 | **E-020** Semester plan from exam dates | E-011 | Medium | §E-020 |
| 5 | **E-015** Mock exams | E-011, E-009 | Large | §E-015 |
| 6 | **E-021** CSC106 in Python and C | E-011 | Medium | §E-021 |
| 7 | **E-022** CSC104 web (SQL, JavaScript) | E-021 | Large | §E-022 |

Frontend screens. Each starts once its backend task is merged:

| Screen | Start after | Design file |
|---|---|---|
| **V-005** Past paper | now (sharing switch after E-010) | `PastPaper.dc.html` |
| **V-010** Reviewer evidence view | E-008 | `ReviewQueue.dc.html` |
| **V-006** Assignment | E-013 | `Assignment.dc.html` |
| **V-011** Today "Start here" by exam priority, course page readiness | E-011 | `Main.dc.html`, `Module.dc.html` |
| **V-007** Exams hub | E-020 | `Exams.dc.html` |
| **V-008** Mock CBT and **V-009** Results | E-015 | `MockLive.dc.html`, `MockExam.dc.html` |

"High risk" tasks decide what counts as evidence or what is shared between students. Have a second person review them before merging.

---

## 7. Task-by-task instructions

Each task below says what to build, the things that are easy to get wrong, and how to prove it works. The full data model and function signatures are in `docs/14_PHASE_3G_BUILD_PLAN.md`.

### E-012 Notes grounded in the student's uploads

- **Build:** study notes that use the student's own uploaded files first, with citation chips like "Week 4 notes, p. 3".
- **Easy to get wrong:**
  - Page numbers aren't stored per chunk yet. Add them in `packages/learning/src/materials/extract.ts` and `chunk.ts`.
  - **Check every citation in code** against stored chunks and pages (D-30). Drop an invalid citation; never show it.
  - A student must only ever see citations to their own files.
  - Keep the notes page layout from V-003 (`apps/web/src/app/(app)/courses/[courseId]/concepts/[conceptId]/`).
- **Prove it:** upload notes, open a concept's notes, and see chips that point to the right file and page. Add tests for a made-up citation being dropped, and for another student's file never being cited.

### E-019 Prerequisites across modules

- **Build:** links between courses, for example MTH102 integration before PHY102 Gauss's law, so a gap is taught from the course it belongs to.
- **Easy to get wrong:**
  - The AI suggests links and code validates them: no cycles, both concepts exist (D-24).
  - Send the student to the other course. Never mix two courses' content.
  - This task edits `service.ts`, `types.ts`, `view.ts`, `next-action.ts` and `progress.ts`. **Nothing else may edit those files while it runs.**
- **Prove it:** a test where a student weak on an MTH course prerequisite is sent there from a PHY course concept.

### E-008 Teacher role and answer-review queue

- **Build:** a `teacher` role and a queue of "proposed" and "disputed" questions, showing all their evidence side by side, sorted by how many students they affect.
- **Easy to get wrong:**
  - Only admins grant the teacher role, retire questions, or clear decisions.
  - A teacher is scoped to one institution (D-31).
  - An admin's decision always beats a teacher's (already enforced in `packages/core/src/key-status.ts`).
  - Decisions are written as `human` evidence through `addKeyEvidence` (`packages/db/src/repo/keys.ts`). Never set the status directly.
- **Prove it:** a teacher verifies a question and its status becomes "verified"; an admin then disputes it and the admin wins; a teacher from another institution can't see it.

### E-010 Opt-in sharing of past questions ⚠

- **Build:** a student can choose to share their extracted past questions with other students taking the same course code at the same university.
- **Easy to get wrong:**
  - Off by default.
  - Shared questions carry **no uploader identity**.
  - Questions merge only between students who both opted in.
  - When consent is withdrawn, the student's contribution is removed (rules in D-21).
  - Notes, mark schemes and assignments are **never** shared.
  - E-005 already respects shared contributions in `heldByOthers` and `isHeld`. Use them.
- **Prove it:** tests that a non-sharing student's questions never appear for others, withdrawal works, and no name or file ever leaks.

### E-013 Assignment modes (Guided / Help)

- **Build:** a per-assignment switch. **Guided is the default:** hints, checks the student's own working, gives feedback on drafts. **Help** gives a full worked solution.
- **Easy to get wrong:**
  - An answer given after seeing the Help solution is stored at hint level 5, so it **doesn't raise mastery** (E-005 practice already supports mode `assignment_help`).
  - After Help, offer a "similar question" to try alone: a verified question from the same course on the same concept (D-28).
  - The Me page has a marked spot for an "Assignment help" setting.
- **Prove it:** a test that a Help answer never changes mastery, and that the follow-up question does.

### E-011 Exam blueprint and study priority

- **Build:** for each concept, how often it appears in past papers, the marks, the question styles and how recently it appeared. Then **priority = exam weight × (1 − mastery)**, computed in code and used by the next-step logic (D-23).
- **Easy to get wrong:**
  - You need an exam date per course. Either read it from a `timetable` upload or let the student type it in. Decide which with the project owner and record it as D-36.
  - This task takes over `next-action.ts` and `progress.ts` after E-019.
- **Prove it:** tests with hand-worked numbers for weight and priority; a weak, often-tested topic comes first.

### E-009 Re-marking when an answer key changes ⚠

- **Build:** when a question's key becomes verified or changes, re-grade every attempt on it, recalculate mastery, and tell affected students. Also void attempts on retired questions.
- **Easy to get wrong:**
  - Mastery is calculated step by step and normally never goes down. So **replay the history from the start** and append a correction event; never edit old events (D-17).
  - Handle two key changes arriving at once (concurrency).
- **Prove it:**
  - a key correction lowers a student's mastery and records why
  - a retired question's attempts stop counting
  - running the job twice changes nothing the second time

### E-023 Small follow-ups from E-006

- **Build:**
  1. Include visible past questions in the short check at the start of a session, and in the reload after more questions are generated.
  2. Stop a re-seed of the authored course from overwriting a key a human verified.
- **Prove it:** one test for each.

### E-020 Semester plan

- **Build:** study priority across courses, using exam dates, credit units (a 3-unit course weighs more), weakness and how close the exam is. It's shown on the Today page.
- **Prove it:** tests with hand-worked numbers.

### E-015 Mock exams

- **Build:** a timed mock exam.
- **Easy to get wrong** (rules in D-27):
  - at least 10 verified questions, chosen by exam weight
  - 67.5 seconds per question
  - the deadline is enforced on the server, not just shown in the browser
  - mock answers count as transfer evidence
  - no hints or tutor during the exam
- **Prove it:** tests that a late submission is rejected, a course with fewer than 10 verified questions can't start a mock, and the mix of questions follows exam weights.

### E-021 CSC106 in Python and C

- **Build:** the student picks Python or C for CSC106. Questions exist in both languages, and algorithm-trace questions ("the array after two passes of bubble sort") are checked against a reference implementation in the sandbox.
- **Note:** the C sandbox (E-018) and Python sandbox already exist (`packages/learning/src/sandbox-c.ts`, `sandbox.ts`).

### E-022 CSC104 web

- **Build:**
  - SQL questions run in SQLite inside the Python sandbox.
  - JavaScript runs in QuickJS compiled to WebAssembly (D-26), with the same limits as the other sandboxes: no network, no files, timeout, output cap.
  - HTML, CSS and PHP questions are checked by grounding and agreement.
- **Note:** this task is the schema owner in its wave and may edit `schema.ts`.

### V-005 to V-011 (frontend screens)

- **Build:** each screen to its design file in `docs/design/semester-redesign/`, following `docs/13_FRONTEND_REDESIGN.md`.
- **Easy to get wrong:**
  - **No fake data.** Show only what the backend provides; leave out or explain anything that isn't built.
  - Put page styles in a CSS file next to the route, not in `globals.css`.
  - V-010 fills the empty `data-slot="answer-evidence"` area already in `/admin`.
- **Prove it:** the browser checks from section 5, step 5. Afterwards, run the full walkthrough:

  ```bash
  bun run --cwd apps/web e2e
  ```

  It must report `"passed": true`. The walkthrough writes `docs/e2e-<date>/` and `docs/E2E_VALIDATION_<date>.json`; commit them only when you mean to record a validation run.

---

## 8. Known issues to keep in mind

- **One question of a three-question PDF wasn't extracted** in a fake-mode browser test. It's probably the scripted fake reply, not the real extractor. Check when you build V-005.
- **`GENERATION_EXTRA_DOMAINS` doesn't work on a staging deploy**, because `next build` always sets `NODE_ENV=production`. New subject areas can only be tried in local dev until they pass review.
- **The learning service caches each course for 60 seconds per server.** Changes made by background jobs can take up to a minute to show on another server.
- **The "N" circle in dev screenshots** is the Next.js dev indicator. It isn't part of the app.

---

## 9. Things only a person can do (not code)

These block a real launch whatever happens with the code. Some may be yours to arrange:

1. **Choose real AI models.** Put their ids in `packages/ai/src/default-config.ts` (replace the `TODO-*` entries) using `docs/MODEL_SELECTION_RUNBOOK.md`, then run the prompt checks with real keys (tasks Q-001, Q-002).
2. **Human review of answer keys** (Q-004, `docs/HUMAN_REVIEW_SHEETS.md`).
3. **Quality test for the new subject areas:** `bun run bench:generation -- --domain communication,computing,social_studies,statistics` with real keys, then a person reviews the results (G-009). Only then switch those subject areas on in production.
4. **Essay-marking test:** at least 60 real GST111 answers to at least 6 questions, with student consent, each marked by two people, then `bun run --cwd packages/learning eval:rubric <file.csv>`. Until it passes, essay-type grades don't count toward mastery.
5. **Fact cards** for the factual courses (COS101, GST111, GST112, CYB106): `bun run --cwd packages/learning facts:import <file>`.
6. **Pilot material:** real past papers and mark schemes, and a person checks the extraction on four papers.
7. **Missing course data:** second-semester credit units, the full CSC106 outline, the PHY107 and PHY108 outlines.
8. **Production setup:**
   - set `JOBS_SECRET` and a cron that calls `POST /api/jobs/tick` every minute with the `x-jobs-secret` header
   - run the database migrations (0016 to 0022 so far, plus any you add) **before** deploying the app
   - run `bun run db:seed` once
9. **Update `CLAUDE.md`:** it lists OpenRouter and Gemini as the AI providers, but the code also uses CleanAPIs.
10. **The MVP go/no-go decision** (task O-011).

---

## 10. When everything is done

1. Run the four checks from section 4.5 and the full browser walkthrough on the integration branch.
2. Open a pull request from `claude/eloquent-noether-03p3mw` into `main`. List what's included, the test results, and every item in section 9 that's still open.
3. Hand back to the project owner.

---

## Quick reference

```bash
# setup
bun install
cp .env.example .env.local
bun run --cwd packages/db db:migrate
bun run --cwd packages/db db:seed

# run
bun run --cwd apps/web dev
TUTORIO_E2E_FAKE=1 DATABASE_URL= bun run --cwd apps/web dev    # no keys, no DB

# check (all must pass)
bun run typecheck
bun run lint
bun run test
bun run --cwd apps/web build

# one package / one file
bun run --filter @tutorio/learning test
cd packages/learning && bun test src/keys

# new migration
bun run --cwd packages/db db:generate --name e008_reviewers

# real-Postgres db tests
cd packages/db && TEST_DATABASE_URL=postgres://USER:PASS@localhost:5432/postgres bun test --timeout 60000 src/<file>.test.ts

# full browser walkthrough
bun run --cwd apps/web e2e

# run background jobs now
curl -X POST -H "x-jobs-secret: $JOBS_SECRET" http://localhost:3000/api/jobs/tick
```
