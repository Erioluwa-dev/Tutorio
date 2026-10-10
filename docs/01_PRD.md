# 01 — Production PRD

## 1. Product definition

### Working name
Student AI Learning System

### One-line definition
An adaptive AI learning system that diagnoses what a student knows, teaches what they need, tests whether they can apply it, diagnoses mistakes, and continuously adapts the next learning action.

### Problem
Most AI tutors optimize for producing useful answers. They do not reliably optimize for durable learning. A student can read an explanation, feel that it makes sense, and still be unable to solve a novel problem.

Students need:
- diagnosis before instruction
- active recall instead of passive consumption
- controlled assistance
- explanation of mistakes, not just correction
- repeated testing
- prerequisite reasoning
- persistent mastery state
- a clear next-best learning action

### Target users — MVP
Primary: secondary-school, university, and self-directed learners who want to master a topic or prepare for an assessment.

Initial use case: technical/academic subjects where answers can be evaluated reasonably well, especially mathematics and programming.

MVP content: a student can name any topic. Tutorio generates a verified course for it (concept map, diagnostic and practice questions) and reuses it for later students with the same request (D-8). Generation is enabled for **basic programming and mathematics** first so its quality can be benchmarked; other domains are turned on once they pass. The hand-authored **recursion** curriculum stays as the reference course and the benchmark baseline.

### Non-goals for MVP
- full LMS replacement
- live classroom management
- social network
- teacher marketplace
- autonomous grading of high-stakes official exams
- generated courses in domains that have not passed the generation benchmark (D-8)
- dozens of visible AI personalities
- multi-model debate for every interaction
- executing student-submitted code
- LLM-generated assessment questions (MVP uses the authored question bank)
- spaced review (requires delayed re-testing; Phase 2)

---

## 2. Product principles

1. **Learning over answering.**
2. **Evidence over self-reported confidence.**
3. **Attempt before solution whenever appropriate.**
4. **Diagnose the error, not merely the answer.**
5. **Use the cheapest capable model for each task.**
6. **Escalate difficult reasoning rather than making every task expensive.**
7. **Never pretend certainty where evidence is weak.**
8. **Every learning interaction should update the student's knowledge state.**
9. **The next action should be explainable.**
10. **The system must be measurable against a simple single-model tutor baseline.**

---

## 3. Core user journey

### Journey A — Learn a topic

1. Student selects a topic.
2. System identifies prerequisites and asks a short diagnostic.
3. Diagnostic agent estimates knowledge by concept.
4. Orchestrator selects an intervention.
5. Teacher provides a concise explanation.
6. Student attempts a problem.
7. Evaluator checks the answer and reasoning.
8. Error analyzer identifies misconception or skill gap.
9. System gives the minimum useful intervention.
10. Student retries with a related problem.
11. Examiner introduces a novel variation.
12. Judge updates mastery.
13. System recommends the next action.

### Journey B — Prepare for an exam (post-MVP)

1. Student creates a course.
2. Student uploads syllabus/notes/past questions.
3. System extracts topics and prerequisite relationships.
4. Diagnostic samples the student's knowledge.
5. System produces a prioritized study queue.
6. Daily sessions focus on high-value weaknesses.
7. Past-question performance updates the knowledge model.
8. Spaced review re-tests previously learned material.
9. Exam mode simulates assessment conditions.

### Journey C — Project-based learning (post-MVP)

1. Student chooses a project.
2. System maps required skills.
3. Student builds.
4. System refuses unnecessary rescue and uses hints.
5. Debugger classifies errors.
6. Teacher fills missing concepts.
7. Student resumes building.
8. Mastery is inferred from independent application.

---

## 4. MVP functional requirements

### FR-001 Authentication
Student can create/sign into an account.

Acceptance:
- authenticated sessions
- secure password/OAuth implementation
- protected student data
- logout/session invalidation

### FR-002 Learning goal
Student can create a learning goal (a Course in the data model) with:
- topic (MVP: chosen from available seeded curricula)
- self-reported starting confidence
- optional target date
- optional level

Learning sessions run inside that goal.

### FR-003 Diagnostic
System selects 3–8 diagnostic questions from the topic's question bank, covering the target concept and its prerequisites.
Each question must map to one or more concepts.

Output:
- concept-level evidence
- confidence estimate
- identified prerequisites
- recommended starting point

### FR-004 Teaching
Teacher agent receives:
- target concept
- demonstrated prerequisite knowledge
- known misconceptions
- student level
- prior attempts

Teacher must:
- explain only what is needed
- use examples
- avoid revealing solutions to active problems prematurely
- end with an attempt/check

### FR-005 Practice
System selects a problem from the question bank aligned with:
- target concept
- difficulty
- current mastery
- known mistakes
- questions the student has not yet seen (for retry and transfer items)

MVP selects from the authored bank so every item has a verified answer key. LLM-generated items are post-MVP and require automated answer verification first.

### FR-006 Evaluation
System evaluates:
- correctness
- reasoning (when the question asks for an explanation)
- misconception indicators
- the student's self-reported confidence vs. actual result
- assistance (hint level) used

Evaluation produces two separate fields:

`outcome` — one of:
- correct
- partially_correct
- incorrect
- insufficient_evidence

`error_type` (only when outcome is not `correct`) — one of the categories in `03_AI_ORCHESTRATION.md`:
- conceptual
- procedural
- interpretation
- careless
- syntax_format
- unknown

Answers with an exact expected value (multiple choice, predicted output, numeric) are graded deterministically. Only free-text reasoning uses an LLM evaluator.

### FR-007 Hint ladder
Student can receive progressive assistance. This ladder is canonical; other docs reference it.

0. no hint (student attempts unaided)
1. directional hint
2. conceptual hint
3. analogous example
4. partial solution
5. full solution

Default behavior is to delay level 5 unless justified. After a level-5 hint, mastery for that concept cannot increase until the student independently solves a fresh question.

### FR-008 Reteaching
If a misconception is detected, system generates a targeted intervention rather than repeating the original lesson verbatim.

### FR-009 Mastery
Each concept has a mastery state:
- UNKNOWN
- INTRODUCED
- DEVELOPING
- PROFICIENT
- MASTERED
- REGRESSED

Mastery must be based on evidence from attempts, not only conversation. Transition rules are defined in `04_DATA_MODEL.md`.

MASTERED requires retention after a delay (spaced review, G-012): an independent correct answer at least 7 days after PROFICIENT. The review screens (G-013) are not built yet.

### FR-010 Persistent progress
System persists:
- sessions
- questions
- answers
- evaluations
- mastery updates
- misconceptions
- hints used (level, question, time)
- learning history
- every mastery change with the evidence that caused it

### FR-011 Next-best action
After every meaningful interaction, orchestrator produces:
- next action
- reason
- target concept
- expected outcome

### FR-012 Basic dashboard
Student sees:
- current course/topic
- mastery by topic
- weak areas
- recent activity
- next recommended action

---

## 5. Post-MVP requirements

Phase 2:
- additional seeded topics
- sandboxed code execution for programming answers
- LLM-generated questions with automated answer verification
- PDF/document ingestion
- syllabus extraction
- past-question analysis
- knowledge graph
- spaced repetition
- exam mode
- project mode
- Socratic mode
- richer analytics

Phase 3:
- multi-provider model routing
- research agent
- source-grounded answers
- prediction calibration
- personalized intervention policies
- teacher dashboard

Phase 4:
- team/class features
- institutional deployment
- outcome-based model evaluation
- automated council policy optimization

---

## 6. Success metrics

### Learning metrics
Primary:
- pre-test → post-test improvement
- delayed retention after 7+ days
- transfer to novel problems
- misconception resolution rate

Secondary:
- assistance dependency
- time to mastery
- repeat-error rate
- confidence calibration

### Product metrics
- session completion
- return rate
- recommended-action acceptance
- average learning session length
- topic mastery progression

### AI quality
- evaluator agreement
- grading accuracy
- hallucination rate
- inappropriate answer leakage
- intervention relevance
- model cost per mastered concept

---

## 7. MVP acceptance test

A fresh student must be able to:
1. select "recursion"
2. complete a diagnostic
3. receive a tailored explanation
4. solve a problem
5. receive feedback explaining the error
6. receive a targeted retry
7. solve a novel transfer problem
8. receive a mastery state with the evidence behind it
9. close the app
10. return later and see persistent progress

The system fails MVP acceptance if it behaves like a normal chatbot throughout this flow.

---

## 8. Product risks

### Risk: AI grades incorrectly
Mitigation: structured answer rubrics, deterministic checks where possible, confidence thresholds, review/escalation.

### Risk: student becomes dependent on AI
Mitigation: hint ladder, attempt-first policy, delayed solutions, independent checks.

### Risk: system over-teaches
Mitigation: short intervention policy and diagnostic evidence.

### Risk: multi-agent cost explodes
Mitigation: orchestrator routing, model tiers, caching, batching, context minimization.

### Risk: fake mastery
Mitigation: novel transfer questions and delayed retrieval.

### Risk: personalization becomes arbitrary
Mitigation: every student-state update must cite observable evidence.

---

## 9. MVP product promise

"Don't just get an explanation. Get to the point where you can actually do it."
