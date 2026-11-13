# 10 — Screen Plan

Planning only, no code. Builds on `05_UX_SPEC.md`. Screens are listed in the order a student meets them; build order is at the end.

## Decisions

| Question | Decision |
|---|---|
| Course detail: own page or part of dashboard? | Own page (`/courses/[id]`). The dashboard is already crowded and a student with 2+ courses needs one course's shape. |
| Feedback: own route or inline? | Inline in the session, so Retry and Next stay one tap away. |
| Generating wait (~1 min): designed screen? | Yes, and build it first. Today it fails loudly. |
| Review and exam mode | Review gets a dashboard slot now and ships later. Exam mode is post-MVP, no slot. |
| Admin review queue (templates, fact cards) | Internal-only `/admin/review`, after the student screens. |

## Existing routes

`/`, `/sign-in`, `/sign-up`, `/dashboard`, `/learn/[sessionId]`. The session route swaps views by state (diagnostic, prerequisite check, teaching, practice, feedback, mastery summary, paused/completed).

## Screen inventory

### 1. Landing — `/`
Promise and entry, shown rather than claimed (R-003): hero with the real practice frame, the six-step session, a public three-question check that names the starting point, a mastery evidence card, an honesty block, FAQ, and sign-up and sign-in calls to action.

### 2. Auth — `/sign-in`, `/sign-up`
Email and password, inline errors, redirect to dashboard. No change.

### 3. Home / Dashboard — `/dashboard`
"Where am I, what's next."
- Next-best action card (concept, why this one, Start/Resume) — most prominent element.
- Resume strip for paused and in-progress sessions.
- Courses with per-concept mastery badges (UNKNOWN, INTRODUCED, DEVELOPING, PROFICIENT, MASTERED, REGRESSED).
- Weak areas in plain language, with misconception descriptions.
- Recent activity.
- "Reviews due" slot, hidden until review ships.
- States: first-run empty (start-course form inline), all complete, load error.

### 4. Start course — `/courses/new`
- Fields: topic, goal, level, self-confidence, target date.
- Domain hint (programming, maths, physics, chemistry) and what-happens-next copy ("short check first, about 5 min").
- Option to pick the hand-authored recursion course.
- States:
  - **Generating:** its own screen with progress copy, not a disabled button.
  - **Refused:** unsupported topic; explain and suggest the closest supported one.
  - **Limited:** daily cap reached; show when it resets.
  - **Failed:** generation error with retry.

### 5. Course detail — `/courses/[id]`
- Progress header (concepts PROFICIENT or above, out of total).
- Concept list in curriculum order with mastery badge and prerequisite hints.
- Study queue ("up next", the orchestrator's recommendation).
- Start/Resume session per concept.

### 6. Learning session — `/learn/[sessionId]`
One route, each state a designed screen. Chrome: concept context bar, interaction, answer, hint, confidence, progress. Never show agent chatter. Always answer: what am I learning, why, what next.

| Sub-state | Content |
|---|---|
| 6a Diagnostic | "Checking where to start", question N of M, why it's asked, 3–8 questions, no teaching |
| 6b Prerequisite check | Same chrome, labelled "quick check on foundations" |
| 6c Teaching | One small chunk: what you already know, the new idea, [Try a question] |
| 6d Practice | Prompt, answer input by type (MCQ, exact value with unit, code output, free text), hint button, confidence selector, progress. Attempt-first: no "show solution" shortcut |
| 6e Hint reveal | Inline and progressive (directional, conceptual, example, partial). Shows hint level used. Full solution is delayed and warns that mastery growth pauses until an independent solve |
| 6f Feedback | Inline after submit: what was right, what went wrong, why, one small correction, [Retry] or [Next]. No answer dumps |
| 6g Mastery update | Concept state, evidence (e.g. "2 independent correct, 1 with hint"), remaining weakness, what unlocks next. No fake points |
| 6h Paused / Completed / Failed | Resume link, back to dashboard. Friendly message with retry, never raw error text |

### 7. Concept mastery — `/courses/[id]/concepts/[conceptId]`
Mastery state, evidence, misconceptions seen, remaining weakness, "Practice this".

### 8. Session summary
End of a session: what moved, what is still weak, suggested next step, [Continue] or [Back to course].

### 9. Review session — `/review` (post-MVP, slot reserved)
Due items listed with a count on the dashboard. Reuses the session UI. Mastered concepts need a check 7 days later.

### 10. Settings — `/settings` (post-MVP)
Profile, password, sign out. Account deletion only if `07_SECURITY_PRIVACY.md` requires it.

### 11. Admin review — `/admin/review` (internal, post-MVP)
Template and fact-card review queue (backend exists). Internal users only.

## Cross-cutting

- **Empty states:** new user with no courses.
- **Loading:** skeletons; the long generation wait is a dedicated screen.
- **Errors:** not found, session expired, unsupported topic. Use the friendly-message path, with a retry action.
- **Accessibility:** keyboard navigation, screen-reader labels, contrast, no color-only meaning (mastery shown as text plus color).
- **Mobile:** every screen responsive.

## Happy path

Landing, Auth, Home (empty), Start course, Generating, Diagnostic (6a), Teaching (6c), Practice (6d), Feedback (6f), Retry or transfer, Mastery (6g), Session summary, Home (updated), Course detail.

## Build order

MVP:
1. Start course and Generating (and refused, limited, failed states).
2. Session sub-states: feedback, hint reveal, mastery update, paused/failed.
3. Course detail (with Concept mastery and Session summary).
4. Dashboard rework (next-best action, resume, weak areas, empty state).

Post-MVP:
5. Settings (screen 10).
6. Admin review (screen 11).
7. Review session (screen 9, after spaced review ships; see `08_EXECUTION_PLAN.md`).

## Out of scope

Exam mode, concept graph view, OAuth, gamification.
