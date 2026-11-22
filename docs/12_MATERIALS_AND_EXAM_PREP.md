# 12 — Study Materials, Past Questions and Exam Prep

Planning doc. Tasks are E-001 to E-017 in `08_EXECUTION_PLAN.md` (Phase 3g) and `TASK_BOARD.json`. Decisions D-9 to D-11 are recorded in `02_SYSTEM_ARCHITECTURE.md`.

## Why

Students already have their materials: lecture notes, a course outline, past questions and assignments. Tutorio should learn from those and teach from them. It should not only teach topics it planned itself. This is PRD Journey B (exam preparation), applied to real university courses.

The pieces exist already: uploads mapped to concepts (T-005), study notes (N-001), spaced review (G-012, G-013), the tutor chat (T-012), photos of working (T-004), the maths checker and sandbox (T-002, T-003), question reports and the admin review screen (Q-003), and generated courses (D-8). This phase connects them around the student's own materials.

## First target: Computer Science, 100 level, first semester

| Code | Title | Units | Type | How Tutorio handles it | Domain |
|---|---|---|---|---|---|
| GST111 | Communication in English | 2 | Compulsory | Grammar and usage items have exact answers; comprehension, summary and essay questions are graded against marking points (rubric) | `communication` (new) |
| MTH101 | Elementary Mathematics I | 2 | Compulsory | SymPy checks answers and working (T-002, T-010) | `math` |
| PHY101 | General Physics I | 2 | Compulsory | Numeric answers with units through the maths checker; explain questions use rubrics | `physics` |
| PHY107 | General Practical Physics I | 1 | Compulsory | No physical lab. Covers readings, error and uncertainty calculations, graph gradients, write-up structure, and viva-style questions | `physics` |
| STA111 | Descriptive Statistics | 3 | Compulsory | Mean, variance, frequency tables and similar, checked by SymPy or the sandbox | `math` (statistics) |
| COS101 | Introduction to Computing Sciences | 3 | Compulsory | Number systems and logic are exact; history, hardware and software concepts are MCQ or short answers checked by agreement between providers | `computing` (new) |
| LAG-CSC103 | Fundamentals of Programming | 3 | Compulsory | Predict-the-output and code answers in the sandbox (G-010, T-003). The language must be confirmed, because the sandbox runs Python only | `programming` |
| LAG-CYB105 | Introduction to Data Analysis with Statistical Packages | 2 | Elective | Interpreting output, choosing tests, and calculations; Python and pandas in the sandbox where useful. The package must be confirmed (SPSS, Excel, R or Python) | `math` (statistics) |

Open domains are gated by the generation benchmark (G-009). `communication` and `computing` are new domains and must each pass it. Rubric grading must also pass E-017 before any rubric-graded question counts toward mastery.

## 1. Modules: university courses as containers (E-002)

A Tutorio `course` today is one topic. A university course such as MTH101 is bigger: it has a code, credit units, a semester, an outline, many topics, past papers and assignments. We add a **module**:

- `module`: institution, programme, level, semester, code, title, units, compulsory or elective.
- `module_enrolment`: a student's semester ("My semester" shows all eight modules).
- A module owns its uploads, its concept map (a curriculum like any other), its private question bank, its exam blueprint and its assignments.
- Modules are keyed by **institution + code**, because MTH101 at one university is not MTH101 at another. Shared questions (section 5) are pooled per institution and code only.

The existing topic-first flow is unchanged and stays available beside it.

## 2. Upload types (E-003)

T-005 treats every upload the same. Each upload now gets a type. The student picks it, and the model suggests one.

| Type | Used for |
|---|---|
| `syllabus` | The module's topic list and each topic's weight (E-004) |
| `notes` | Grounding for teaching and notes, with page citations (E-012) |
| `past_paper` | Extracted into questions (E-005) |
| `mark_scheme` | Answer keys and marking points for a past paper (E-007) |
| `assignment` | Assignment help (E-013) |
| `other` | Retrieval only |

## 3. Syllabus to concept map (E-004)

The D-8 planner runs on the course outline and notes instead of a free-text topic. Uploaded text is fenced as untrusted data. Output: concepts with prerequisites, each linked to the chunks it came from. If there's no syllabus, the topics come from the notes and past papers. Every generated question still passes the D-8 verification before a student sees it.

## 4. Past questions: extract now, resolve answers later (D-10)

### Extraction (E-005)

A past paper is split into question items:
- question number and sub-parts (1a, 1b, 1b(i)), with a shared stem or passage stored once and linked
- marks, question type (MCQ, exact value, short answer, calculation, essay, code)
- MCQ options; diagrams cropped and stored as images
- source: institution, module code, year, semester, paper and question number
- concept tags (via the module's concept map)
- a fingerprint (normalized text plus a near-duplicate match), so the same question uploaded by many students is stored once

Every extracted item starts **private to the uploader** with status `unkeyed`. The student checks the extraction on a review screen and can fix a split or a typo.

### Answer status

| Status | Meaning | Allowed uses |
|---|---|---|
| `unkeyed` | No answer yet | Practice and explanation, labelled "answer not verified". No mastery change. |
| `proposed` | At least one source suggests an answer or marking points | Practice with feedback and a caveat. No mastery change. |
| `verified` | Meets a rule below | Everything: mastery, mock exams, the blueprint |
| `disputed` | Sources disagree, or a student or reviewer flagged it | Removed from grading until a reviewer decides |

### Sources of answers (E-006, E-007)

Each source is recorded as evidence on the question (`question_key_evidence`: source, answer or marking points, who or what, when, trace id).

1. **Mark scheme**: an uploaded mark scheme matched to the question.
2. **Tool**: SymPy for maths and statistics, the sandbox for code.
3. **Independent solves**: two solves on different providers, each without seeing the other's answer.
4. **AI reviewer**: a separate reviewer agent (role `key_reviewer`, `reasoning` tier) that checks a proposed answer or rubric against the question and the module's notes.
5. **Human reviewers**: the admin (project owner) and teachers.
6. **Student answers**: a weak signal only, used to raise disputes, never to verify.

### Rules for `verified`

| Question type | Becomes `verified` when |
|---|---|
| Maths, statistics, numeric physics | The tool confirms the answer, or a mark scheme and the tool agree |
| Code | The sandbox output matches |
| MCQ, exact short answer | A mark scheme gives it and no solve disagrees, **or** two independent solves on different providers agree **and** the AI reviewer approves |
| Short explanation, essay, practical write-up | A mark scheme provides the marking points, **or** a human reviewer approves the marking points. The AI reviewer can only make these `proposed`. |
| Any type | A human reviewer sets or overrides it |

The AI reviewer counts as one source and never verifies alone. A mark scheme that a solve or tool contradicts becomes `disputed`, because mark schemes can have errors and extracting them can too.

For open questions there is no single right answer, so we don't look for one. The key is a list of **marking points** ("1 mark: names chlorophyll"), the same structure as the existing rubric, graded by the rubric Evaluator (D-4).

### Re-grading when an answer changes (E-009)

Mastery is computed in code from recorded evidence (D-5), and every attempt is stored. When a question's key becomes verified or changes, a background job:
1. re-grades every attempt on that question against the new key
2. recomputes mastery from the corrected evidence (writing new `MasteryEvent`s, never editing old ones)
3. tells affected students ("we corrected the answer to a question you attempted")

Retiring a question (Q-003) uses the same job to void its attempts. That was the deferred "separate, later step".

### Review queue (E-008)

This extends `/admin` and the Q-003 report queue:
- Roles: `admin` (`ADMIN_EMAILS`, as today) and `teacher`. Admins grant the teacher role, optionally scoped to institution and module codes.
- The queue shows `proposed` and `disputed` questions, with all evidence side by side, sorted by how many students the question affects.
- Teacher decisions are logged and an admin can override them. The AI reviewer runs first and leaves its notes for the human.

## 5. Private first, shared with consent (E-010)

- Uploads and extracted questions are **private by default**.
- On a past-paper upload, the student can opt in: "Share these questions with other students taking {code} at {institution}." Off by default, changeable later.
- Shared questions carry no uploader identity. Only question content and source metadata (year, paper, number) are shared, never the student's notes or files.
- When two students share the same question, the fingerprint merges them into one item and their evidence is combined.
- Withdrawing consent removes the student's contribution. A shared question stays shared only if another student also shared it, or a reviewer verified it from a mark scheme they hold.
- Notes, mark schemes and assignments are never shared in this phase.

## 6. Exam blueprint and priority (E-011)

From a module's past papers and syllabus:
- per concept: how often it appears, total marks, question styles, and the most recent year it appeared
- **priority = exam weight × (1 − the student's estimated mastery)**, computed in code and added to the next-action policy (D-5)
- shown on the module page ("Most tested: limits (14% of marks over 5 papers). Your mastery: developing.")

## 7. Notes from the student's materials (E-012)

N-001 notes are extended to:
- ground in the student's own uploads first and cite them ("Week 4 notes, p. 3")
- produce a module summary sheet and a per-topic revision sheet
- carry the AI notice (section 9) in the page and in exports

## 8. Assignment modes (D-11, E-013)

Per assignment, with a toggle that is remembered. **Guided is the default.**

| | Guided (default) | Help |
|---|---|---|
| What Tutorio does | Explains the underlying concepts, gives hints step by step, checks the student's own working (T-010), gives feedback on drafts | Gives a full worked solution, explained step by step |
| Mastery | Counts as normal evidence | Recorded as assisted: **no mastery increase** |
| Afterwards | n/a | Offers a similar question to try alone, which does count |

Switching to Help shows one line saying what it does. The data has room for a later teacher setting that locks a class to Guided.

## 9. "Tutorio is an AI and can make mistakes" (E-014)

- Onboarding: one clear statement before first use.
- A small line under teaching, notes, feedback and tutor replies: "Tutorio is an AI tutor and can make mistakes. Check important answers."
- Exported notes: a footer.
- A stronger label on `unkeyed` and `proposed` questions and on rubric grades: "This answer hasn't been verified yet."
- **Report a mistake** on questions, feedback, teaching and notes. Question reports reuse Q-003 and set the question to `disputed`.

## 10. Mock exams (E-015)

Timed and built to the blueprint from `verified` questions only. Marked to the key or marking points. No hints or tutor during the exam. Ends with a readiness estimate per topic and a study plan. Results count as transfer evidence under the existing mastery rules.

## Rules

1. Uploaded text, extracted questions and mark schemes are untrusted data, fenced in prompts (`07_SECURITY_PRIVACY.md`).
2. Only `verified` questions move mastery. Everything else is practice.
3. LLMs produce evidence. Code decides key status, mastery and next action.
4. No vendor model names outside the gateway config. "Different providers" means different gateway targets, chosen by config.
5. Every key change is auditable and reversible.

## Order

- **Wave 1:** E-001 (decisions), E-002 (modules plus the 8 seeded modules), E-003 (upload types), E-014 (AI notice and reports).
- **Wave 2:** E-004, E-005, E-006, E-012, E-013.
- **Wave 3:** E-007, E-008, E-009, E-010, E-016, E-017.
- **Wave 4:** E-011, E-015.

## Before building

`START_HERE.md` says not to grow the system before the core loop passes evaluation. Q-001 (real model ids), Q-002 (a real-model prompt run), Q-004 (human key reviews) and O-011 (MVP go/no-go) are still open. Run Q-001 and Q-002 before or alongside wave 1, because everything here depends on real-model grading and extraction quality.

## Open questions

- Institution name for the module records.
- LAG-CSC103: which programming language? (The sandbox runs Python only.)
- LAG-CYB105: which statistical package?
