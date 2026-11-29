# 12 — Study Materials, Past Questions and Exam Prep

Planning doc. Tasks are E-001 to E-022 in `08_EXECUTION_PLAN.md` (Phase 3g) and `TASK_BOARD.json`. Decisions D-9 to D-11 are recorded in `02_SYSTEM_ARCHITECTURE.md`.

## Why

Students already have their materials: lecture notes, a course outline, past questions and assignments. Tutorio should learn from those and teach from them. It should not only teach topics it planned itself. This is PRD Journey B (exam preparation), applied to real university courses.

The pieces exist already: uploads mapped to concepts (T-005), study notes (N-001), spaced review (G-012, G-013), the tutor chat (T-012), photos of working (T-004), the maths checker and sandbox (T-002, T-003), question reports and the admin review screen (Q-003), and generated courses (D-8). This phase connects them around the student's own materials.

## First target: University of Lagos (UNILAG), Computer Science, 100 level

Both semesters are planned. **First semester is running now, so it is built first.** Topics come from the course outlines in the class (NACOS) Drive. UNILAG 100-level exams are largely CBT (computer-based multiple choice), which suits keying by mark scheme, by grounding in course material and by agreement between providers.

### How answers are checked

The engineering for a course depends on how its answers can be checked. Each course belongs to one or more of these groups:

| Group | How a key is verified | Courses |
|---|---|---|
| **A. Maths** | SymPy (T-002, T-010), with units for physics | MTH101, MTH102, STA111, PHY101, PHY102 |
| **B. Code** | Run in the sandbox: Python (G-010, T-003), C (E-018), SQL in SQLite (E-022); algorithm traces checked against a reference implementation | LAG-CSC103, COS102, CSC106, CSC104 (SQL, JavaScript) |
| **C. Factual CBT** | Grounded in the course material with a citation (fact cards and entailment review), then agreement between providers. The right answer is what the course material says, not general knowledge | COS101, CYB106, GST112, GST111 (library), CSC104 (HTML, CSS, PHP, web concepts) |
| **D. Written** | Marking points from a mark scheme or a human reviewer; rubric grading must pass E-017 | GST111 (summary, essay), GST112 and CYB106 essay questions, lab write-ups |
| **E. Practical, simulated** | The tool or lab is simulated (output tables, procedure order, readings); the numbers are checked in the sandbox | LAG-CYB105 (SPSS), PHY107, PHY108, CSC104 page building |

Questions that ask for a drawing (curve sketching, charts, circuit diagrams) become "describe the features" questions with exact answers (turning points, intercepts, asymptotes).

### First semester (now)

| Code | Title | Units | Type | Topics | Groups | Domain |
|---|---|---|---|---|---|---|
| GST111 | Use of English and Library (Communication in English) | 2 | Compulsory | Listening skills; sounds of English; syllable, stress and intonation; effective reading strategies; comprehension and summary; study reading; paragraph writing; essay writing; vocabulary development; word classes and phrases; clauses and sentences; information retrieval tools; search strategy; style manuals | C, D | `communication` (new) |
| MTH101 | Elementary Mathematics I (Algebra and Trigonometry) | 2 | Compulsory | Elementary set theory; real numbers; mathematical induction; quadratic equations; binomial theorem; complex numbers; De Moivre's theorem; circular measure; trigonometric functions of angles | A | `math` |
| PHY101 | General Physics I (Mechanics) | 2 | Compulsory | Newton's laws of motion; work, energy and power; linear momentum and its conservation; centre of mass; circular motion; rigid body dynamics; gravitational forces and fields | A | `physics` |
| PHY107 | General Practical Physics I | 1 | Compulsory | No outline yet | E | `physics` |
| STA111 | Descriptive Statistics | 3 | Compulsory | Basic concepts; data presentation (graphs and charts); measures of location, dispersion and partition; skewness and kurtosis; rates and ratios; index numbers; errors and approximation | A | `math` (statistics) |
| COS101 | Introduction to Computing Sciences | 3 | Compulsory | Introduction to computers; evolution of computers; computer components; software and programming languages; processing models and networks; information representation; introduction to programming; control structures in Visual Basic; the Internet | C (Visual Basic is read and traced, not run; number systems are exact) | `computing` (new) |
| LAG-CSC103 | Fundamentals of Programming (**C**) | 3 | Compulsory | Introduction to computers and C; structured program development; program control; functions; arrays; pointers; characters and strings; formatted input/output; structures, unions, bit manipulation and enumerations; file processing; data structures; sorting algorithms and Big O; the preprocessor | B (needs E-018) | `programming` |
| LAG-CYB105 | Introduction to Data Analysis with Statistical Packages (**SPSS**) | 2 | Elective | Introduction to SPSS; navigating the SPSS environment; data entry and management; data visualisation; correlation; regression; graphing relationships; comparing means; non-parametric tests; advanced statistical analysis | E (statistics recomputed with Python and SciPy) | `math` (statistics) |

### Second semester (planned, built after the first)

Units and compulsory or elective status are still to be confirmed.

| Code | Title | Topics | Groups | Domain |
|---|---|---|---|---|
| GST112 | Nigerian Peoples and Culture | Culture and society; ethno-historical survey of Nigeria; historical foundations of culture; cultural heritage; Christianity, Islam and political culture; gender and culture; Western influence; political economy; diaspora and development; pre-colonial labour; inter-group relations; cities and urban culture; women's contribution to national development; culture of corruption | C, D | `social_studies` (new) |
| MTH102 | Elementary Mathematics II (Calculus) | Functions and graphs; limits and continuity; derivatives; differentiation techniques; curve sketching and extrema; integration basics; methods of integration; definite integrals; area and volume | A | `math` |
| PHY102 | General Physics II (Electricity and Magnetism) | Forces in nature; electrostatics; Coulomb's law; electric field and potential; Gauss's law; capacitance and dipoles; electric field energy; conductors and insulators; DC circuits and Ohm's law; circuit analysis; magnetic fields; Ampère's law; magnetic dipoles; dielectrics; magnetic energy; EMF; electromagnetic induction; self and mutual inductance; Faraday's and Lenz's laws; transformers; Maxwell's equations; electromagnetic waves; AC circuits | A | `physics` |
| PHY108 | General Practical Physics II | No outline or materials yet | E | `physics` |
| COS102 | Problem Solving (**Python**) | Introduction to computing; problems and problem solving; types of problems; algorithms; problem-solving techniques and process; flowcharts and pseudocode; decision tables and trees; implementation and evaluation; Python programming basics | B, C | `programming` |
| CSC104 | Introduction to Web Design and Development | Computer, internet and web basics; browsers and servers; HTML and CSS; JavaScript basics, functions and the DOM; forms and user interaction; development tools; advanced HTML, CSS and JavaScript; Apache and PHP; SQL and phpMyAdmin; client-side and server-side; images and media; form submission; deployment; URLs and navigation; web security | B, C, E | `programming` (web) |
| CSC106 | Introduction to Algorithms and Data Structures (**Python and C**) | Topics from the outline, partly truncated in the copy received: stack and queue implementations; binary trees and traversal; binary search trees; AVL and 2-3 trees; graphs; BFS and DFS; sorting; searching (the full list is to be confirmed) | B | `programming` |
| CYB106 | Basic Theory and Principles of Computer Security | Security concepts; threats, attacks and assets; authentication and access control; database and cloud security; malware and DoS attacks; intrusion detection and firewalls; software and OS security; trusted and multilevel systems; security management and risk assessment; human, legal and ethical issues; cryptography; symmetric and public-key encryption; network and web security; internet security protocols; distributed system security; secure design principles; data security and privacy | C, D | `computing` (new) |

CSC106 questions are offered in both Python and C. The student picks a language; trace questions ("the array after two passes of bubble sort") are language-neutral and checked against a reference implementation (E-021).

### Links between courses (E-019)

The prerequisite map spans modules, so a gap found in one course is taught from the course it belongs to:

- MTH101 → MTH102 → PHY102 (for example, Gauss's law needs integration)
- PHY101 → PHY102
- STA111 → LAG-CYB105
- COS101 → COS102; LAG-CSC103 and COS102 → CSC106
- COS101 → CSC104 and CYB106

### Semester plan (E-020)

From timetables and exam schedules (uploaded as `timetable`), each module gets an exam date. Study priority combines the exam blueprint (E-011), the student's weakness, credit units (a 3-unit course weighs more in GPA) and how close the exam is. Example: "STA111 exam in 9 days, 3 units. Index numbers comes up often and you're weak on it. Start here." Priority is computed in code (D-5).

### First-semester pilot

One course per group first, then the rest of the first semester:

| Group | Pilot | Why |
|---|---|---|
| A. Maths | MTH101 | The SymPy checker exists today |
| B. Code | LAG-CSC103 | The first-semester code course. It needs C in the sandbox, so E-018 moves to wave 1 |
| C. Factual CBT | COS101 | Tests grounding in the lecturer's material |
| D. Written | GST111 | Tests rubric marking against human marks |

STA111, PHY101, PHY107 and LAG-CYB105 follow once the pilots pass. The second semester follows the first.

### Sources and copyright

- Past questions and CBT practice items can enter the shared bank under the sharing rules (section 5).
- Lecture notes and slides are used only to ground teaching and keys, with short cited excerpts. They are never handed out as files.
- Textbooks and paid summaries are never redistributed. A student may upload one for their own private retrieval.

Open domains are gated by the generation benchmark (G-009). `communication`, `computing` and `social_studies` are new domains and must each pass it. Rubric grading must also pass E-017 before any rubric-graded question counts toward mastery.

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
| `timetable` | Exam dates for the semester plan (E-020) |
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

First semester first.

- **Wave 1:** E-001 (decisions), E-002 (modules: first semester seeded with topics, second semester seeded once units are confirmed), E-003 (upload types), E-014 (AI notice and reports), E-018 (C in the sandbox, for the LAG-CSC103 pilot).
- **Wave 2:** E-004, E-005, E-006, E-012, E-013, E-019. Pilots: MTH101, LAG-CSC103, COS101, GST111.
- **Wave 3:** E-007, E-008, E-009, E-010, E-016, E-017, then the rest of the first semester (STA111, PHY101, PHY107, LAG-CYB105).
- **Wave 4:** E-011, E-015, E-020.
- **Second semester:** E-021 (CSC106 in Python and C), E-022 (SQL and JavaScript for CSC104), the `social_studies` domain for GST112, then the eight second-semester modules.

## Before building

`START_HERE.md` says not to grow the system before the core loop passes evaluation. Q-001 (real model ids), Q-002 (a real-model prompt run), Q-004 (human key reviews) and O-011 (MVP go/no-go) are still open. Run Q-001 and Q-002 before or alongside wave 1, because everything here depends on real-model grading and extraction quality.

## Open questions

- Second-semester units, and which courses are compulsory or elective.
- CSC106: the full topic list (the copy received was truncated).
- PHY107 and PHY108: course outlines.
