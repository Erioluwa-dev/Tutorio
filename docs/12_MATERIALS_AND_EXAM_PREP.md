# 12 — Study Materials, Past Questions and Exam Prep

Planning doc. Tasks are E-001 to E-018 in `08_EXECUTION_PLAN.md` (Phase 3g) and `TASK_BOARD.json`. Decisions D-9 to D-11 are recorded in `02_SYSTEM_ARCHITECTURE.md`.

## Why

Students already have their materials: lecture notes, a course outline, past questions and assignments. Tutorio should learn from those and teach from them. It should not only teach topics it planned itself. This is PRD Journey B (exam preparation), applied to real university courses.

The pieces exist already: uploads mapped to concepts (T-005), study notes (N-001), spaced review (G-012, G-013), the tutor chat (T-012), photos of working (T-004), the maths checker and sandbox (T-002, T-003), question reports and the admin review screen (Q-003), and generated courses (D-8). This phase connects them around the student's own materials.

## First target: University of Lagos (UNILAG), Computer Science, 100 level

Both semesters of 100 level. Topics below come from the first-semester course outlines shared in the class (NACOS) Drive. UNILAG 100-level exams are largely CBT (computer-based multiple choice), which suits keying by mark scheme and agreement between providers.

### First semester

| Code | Title | Units | Type | Topics (course outline) | How Tutorio handles it | Domain |
|---|---|---|---|---|---|---|
| GST111 | Communication in English (Use of English and Library) | 2 | Compulsory | Listening; sounds of English; syllable, stress and intonation; reading strategies; comprehension and summary; study reading; the paragraph; essay writing; vocabulary; word classes and phrases; clauses and sentences; library: information retrieval tools, search strategy, style manuals | Grammar, sounds, library and vocabulary items are MCQ or exact answers; summary and essay questions use marking points | `communication` (new) |
| MTH101 | Elementary Mathematics I (Algebra and Trigonometry) | 2 | Compulsory | Sets; real numbers; mathematical induction; quadratic equations; binomial theorem; complex numbers; De Moivre's theorem; circular measure; trigonometric functions | SymPy checks answers and working (T-002, T-010) | `math` |
| PHY101 | General Physics I | 2 | Compulsory | To confirm. The outline in the folder is headed "General Physics III" and covers properties of matter, elasticity, fluids and Bernoulli, surface tension and viscosity, heat and temperature, gas laws, thermal conductivity, thermodynamics, kinetic theory, mean free path | Numeric answers with units through the maths checker; explain questions use marking points | `physics` |
| PHY107 | General Practical Physics I | 1 | Compulsory | No outline yet | Readings, error and uncertainty calculations, graph gradients, write-up structure, viva-style questions. No physical lab | `physics` |
| STA111 | Descriptive Statistics | 3 | Compulsory | Basic concepts; data presentation (graphs and charts); measures of location, dispersion and partition; skewness and kurtosis; rates and ratios; index numbers; errors and approximation | SymPy and the sandbox compute the answers | `math` (statistics) |
| COS101 | Introduction to Computing Sciences | 3 | Compulsory | Introduction to computers; evolution of computers; components of a computer; software and programming languages; processing models and networks; information representation; introduction to programming; control structures in Visual Basic; the Internet | Number systems and representation are exact; history, hardware and networks are MCQ checked by agreement; Visual Basic snippets are read and traced, not run | `computing` (new) |
| LAG-CSC103 | Fundamentals of Programming (**C**) | 3 | Compulsory | Introduction to computers and C; structured program development; program control; functions; arrays; pointers; characters and strings; formatted input/output; structures, unions, bit manipulation and enumerations; file processing; data structures; sorting algorithms and Big O; the preprocessor | Needs C execution in the sandbox (E-018). Until then, C output questions are verified by independent solves only and student C code is not run | `programming` |
| LAG-CYB105 | Introduction to Data Analysis with Statistical Packages (**SPSS**) | 2 | Elective | Introduction to SPSS; navigating SPSS; data entry and management; data visualisation; correlation; regression; graphing relationships; comparing means; non-parametric tests; advanced analysis | SPSS cannot run in Tutorio. Questions cover menu procedures, choosing the right test and reading SPSS output tables; the statistics behind each output is recomputed in the sandbox (Python with SciPy) to verify keys | `math` (statistics) |

### Second semester

Codes from the shared Drive: **GST112, MTH102, PHY102, PHY108, COS102, CSC104, CYB106, COS106** (one resource list says CSC106). Titles, units and topics come from the second-semester course-outline zip, which still has to be read. E-002 seeds these only once they're confirmed. Nothing is guessed.

### Sources and copyright

Course outlines, timetables and past questions guide the module structure and the question bank. Textbooks and paid summaries are never redistributed. A student may upload a textbook for their own private retrieval, but it is never shared (section 5).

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
- **Wave 3:** E-007, E-008, E-009, E-010, E-016, E-017, E-018.
- **Wave 4:** E-011, E-015.

## Before building

`START_HERE.md` says not to grow the system before the core loop passes evaluation. Q-001 (real model ids), Q-002 (a real-model prompt run), Q-004 (human key reviews) and O-011 (MVP go/no-go) are still open. Run Q-001 and Q-002 before or alongside wave 1, because everything here depends on real-model grading and extraction quality.

## Open questions

- Second-semester titles, units and topics (from the course-outline zip).
- PHY101: confirm that the "General Physics III" outline in the folder is PHY101's content.
- PHY107: course outline.
