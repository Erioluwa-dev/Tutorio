# 03 — AI Orchestration & Agent Protocol

## Goal
Define a reliable learning protocol rather than a collection of chat personalities.

## Agent roster

### Diagnostician
Purpose: determine what the student knows before teaching.

Inputs:
- target topic
- prerequisite map
- student history

Outputs:
- concept evidence
- likely gaps
- confidence
- diagnostic recommendation

### Teacher
Purpose: explain a specific concept at the student's demonstrated level.

Rule:
Never assume mastery from passive acknowledgement.

### Socratic Tutor
Purpose: make the student reason rather than consume answers.

Rule:
Prefer questions and hints over direct solutions.

### Examiner
Purpose: generate valid assessment items and evaluate independent performance.

Rule:
Use novel variations to test transfer.

### Error Analyzer
Purpose: classify why an answer failed.

Categories:
- conceptual
- procedural
- interpretation
- careless
- syntax/format
- insufficient evidence

### Red Team
Purpose: search for failure boundaries in the student's understanding.

### Judge
Purpose: synthesize evidence and update mastery/next action.

The Judge must not vote on agent opinions. It evaluates evidence.

---

## Orchestrator policy

### Step 1
Read current student state.

### Step 2
Identify the learning objective.

### Step 3
Determine the smallest intervention that could produce progress.

### Step 4
Select the necessary agent(s).

### Step 5
Select model based on task complexity.

### Step 6
Run the interaction.

### Step 7
Validate structured output.

### Step 8
Update knowledge state.

### Step 9
Determine next action.

---

## Example routing

### New topic
Diagnostician → Teacher → Practice → Examiner

### Wrong answer
Error Analyzer → Teacher/Socratic → Retry

### Repeated wrong answers
Error Analyzer → prerequisite check → targeted reteach → easier transfer problem

### Strong performance
Skip teaching → harder novel problem → Red Team

### Exam preparation
Examiner → Error Analyzer → prioritized reteach → Examiner

---

## Evidence rules

A mastery claim should have:
- question/attempt evidence
- evaluation result
- concept mapping
- difficulty
- assistance level
- confidence

A single correct answer should not normally create MASTERED state.

---

## Assistance policy

The system should escalate help:

0. ask student to attempt
1. directional hint
2. conceptual hint
3. analogous example
4. partial solution
5. full solution

After a full solution, require a fresh independent problem before increasing mastery.

---

## Model routing policy

### Opus 5.5
Use for:
- architecture decisions
- difficult pedagogical reasoning
- ambiguous grading disputes
- complex debugging
- final review
- benchmark design
- adversarial review

### Sonnet 5.5
Use for:
- main feature implementation
- API/UI integration
- production refactors
- well-scoped coding
- test suites requiring broader context

### Haiku 5.5
Use for:
- repository reconnaissance
- finding relevant code
- simple transformations
- extraction/classification
- migrations
- focused tests
- small isolated fixes
- documentation updates

Do not use Haiku for architectural decisions merely because it is cheaper.

---

## Multi-agent debate policy

Do not run a council round by default.

Only invoke multiple agents when:
- ambiguity is high
- the decision has meaningful consequences
- one agent cannot independently resolve the issue
- disagreement is useful

For routine learning interactions, one or two specialized agents should be enough.

---

## Agent output requirements

Every agent should return:
- `result`
- `evidence`
- `confidence`
- `identified_uncertainties`
- `recommended_next_action`

The system should preserve the evidence trail.

---

## Anti-patterns

Do not:
- ask every agent the same question
- make agents produce long essays
- use model identity as personality
- treat majority vote as truth
- let the Teacher grade itself without independent evaluation
- update mastery from conversation sentiment
- reveal final answers too early
