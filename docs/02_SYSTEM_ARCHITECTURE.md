# 02 — System Architecture

## Architecture goal
Keep the MVP simple enough to ship while preserving clean boundaries for later multi-model orchestration.

## Recommended initial stack
- Web: Next.js + TypeScript
- UI: React
- API/application layer: TypeScript
- Database: PostgreSQL
- ORM/query layer: choose one and standardize
- Authentication: established managed auth or secure first-party implementation
- AI gateway: provider abstraction with model routing
- Observability: structured logs + request/agent traces
- Tests: unit + integration + end-to-end
- Deployment: production platform appropriate to the chosen stack

Do not lock vendor-specific infrastructure until Opus reviews the repository and constraints.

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
  |
  +-----------+-----------+-----------+
  |           |           |           |
  v           v           v           v
Diagnostician Teacher   Examiner   Error Analyzer
  |           |           |           |
  +-----------+-----------+-----------+
              |
              v
         Model Gateway
        /      |       \
     Opus    Sonnet    Haiku
              |
              v
       Evaluation/Policy
```

## Core boundaries

### 1. Product API
Responsible for:
- authentication
- courses/topics
- sessions
- answers
- progress

It should not contain giant prompts or model-specific logic.

### 2. Orchestrator
Responsible for:
- selecting the next learning action
- selecting agent role
- selecting model
- assembling context
- applying budget/latency limits
- recording decisions

### 3. Agent layer
Each agent:
- receives a strict input schema
- returns a strict output schema
- has one responsibility
- does not directly mutate arbitrary student state

### 4. Knowledge state
Central source of truth for:
- concepts
- mastery
- misconceptions
- evidence
- prerequisites
- review schedule

### 5. Model gateway
Provides:
- provider abstraction
- model routing
- retries
- timeouts
- structured output validation
- token/cost telemetry

---

## Agent contract

Every agent call should look conceptually like:

```text
AgentInput
  student_state
  task
  evidence
  constraints
  output_schema

AgentOutput
  decision
  evidence
  confidence
  next_action
  warnings
```

Agents should not return arbitrary prose when the orchestrator needs structured data.

---

## State transition

```text
SESSION_STARTED
  -> DIAGNOSTIC
  -> TEACHING
  -> PRACTICE
  -> EVALUATION
  -> ERROR_ANALYSIS
  -> RETEACH or ADVANCE
  -> MASTERY_UPDATE
  -> NEXT_ACTION
```

All transitions should be persisted or recoverable.

---

## Reliability

Required:
- idempotent session updates
- retry-safe model calls
- structured validation
- timeouts
- fallback model policy
- partial failure handling
- trace IDs
- cost telemetry

Never allow a failed model call to silently create a false mastery update.

---

## Cost routing

Default principle:
- Haiku: classification, extraction, simple grading, small transforms, repository exploration, small code tasks.
- Sonnet: production implementation and well-scoped coding/agent tasks.
- Opus: architecture, ambiguous reasoning, difficult debugging, final review.

Anthropic currently describes Haiku 5.5 as optimized for high-volume, cost-sensitive work and small coding/subagent tasks, while Sonnet 5.5 is positioned for agentic coding and Opus 5.5 for the strongest complex work. Use these as routing defaults, not absolute rules. 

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
