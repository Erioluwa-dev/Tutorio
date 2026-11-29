# 13 — Frontend redesign (semester-first)

Planning doc. Tasks are V-001 to V-004 in `08_EXECUTION_PLAN.md` (Phase 3h) and `TASK_BOARD.json`.

## Why

The product is now organised around a student's semester: courses (modules), their materials, exams and the AI notice (Phase 3g). The screens still look like the topic-first MVP. This phase rebuilds the web app to match the semester-first design.

## Reference design

The 19 screens are in `docs/design/semester-redesign/*.dc.html`. They are design-canvas files: open them as a visual reference, not as code to copy. The look keeps the existing tokens in `globals.css` (paper ground, ink, Fraunces headings, Instrument Sans body, forest and mint highlights, blue accent).

## Rules

1. **Buttons, not text links, for actions.** Every action is a button or a full-row tap target, at least 44px tall. The button system:
   - `primary`: ink fill, the main action on a screen
   - `accent`: mint on forest, only inside a forest highlight card
   - `secondary`: outlined
   - `quiet`: tinted, small actions such as "Report a mistake"
   - row: a whole card is the target, with a trailing action label or chevron

   Inline text links stay only inside running prose (for example a citation in notes).
2. **No fake data.** A screen shows only what the backend provides today. Features from the design that are not built yet (past-paper extraction, answer status, exam blueprint and readiness, mock exams, assignment modes, the reviewer evidence view) are left out or shown as a plain empty state that says what will come. Nothing invents numbers.
3. **Phone first.** 390px is the reference width, with a 16 to 20px gutter and no horizontal scroll at 320px. A bottom tab bar on phones (Today, Semester, Review, Me); on wide screens the same destinations sit in the top bar.
4. **Accessibility as before:** real `<button>`/`<a>`, focus rings, 4.5:1 text contrast in light and dark mode, `aria-current` on the active tab, and labels on icon-only buttons.
5. **Behaviour does not change.** Grading, mastery, quotas and access rules stay exactly as they are. This phase is presentation, navigation and copy.

## Screen map (design → app)

| Design | App route | Task |
|---|---|---|
| Landing, Sign up | `/`, `/sign-up`, `/sign-in` | V-001 |
| Tab bar, app bar, button system | `(app)/layout.tsx`, `_components`, `globals.css` | V-001 |
| Onboarding (pick university, programme, level, semester) | `/semester` first visit (UNILAG CS 100L first semester is the only option today) | V-002 |
| Today | `/dashboard` | V-002 |
| My semester, Course page | `/semester`, `/semester/[moduleId]` | V-002 |
| Upload | module and course materials pages | V-002 |
| Practice, feedback, teaching, Ask the tutor, Report a mistake, Notes | `/learn/[sessionId]` views, notes pages | V-003 |
| Me | `/settings` (renamed "Me" in navigation) | V-004 |
| Review queue (desktop) | `/admin` | V-004 |
| Past paper, Assignment, Exams, Mock CBT, Results | not built yet (E-005, E-013, E-015) | later |

## Order

V-001 first, alone, because it owns `globals.css` tokens, the button system and the shell. Then V-002, V-003 and V-004 in parallel; each keeps its page-specific styles in its own CSS file next to its routes, not in `globals.css`.
