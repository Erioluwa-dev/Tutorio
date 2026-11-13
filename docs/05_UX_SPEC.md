# 05 — UX Specification

## UX principle
The interface should feel like a focused learning environment, not a multi-agent chatroom.

## Primary screens

### 1. Home
Shows:
- current courses
- mastery overview
- weak areas
- next-best action
- review due *(post-MVP, needs spaced review)*

### 2. Course
Shows:
- course progress
- concept list (graph view post-MVP)
- mastery state
- study queue

### 3. Learning session
Layout:
- concept/context
- current interaction
- answer input
- hint button
- confidence selector
- progress indicator

Avoid showing internal agent chatter.

### 4. Feedback
Show:
- what was correct
- what went wrong
- why
- next small correction
- retry action

Avoid giant answer dumps.

### 5. Mastery
Show:
- concept state
- evidence
- remaining weakness
- next review date *(post-MVP)*

### 6. Exam mode (post-MVP)
Show:
- timer where appropriate
- questions
- no-answer-leak policy
- final report

---

## Interaction principles

### Attempt-first
Student should normally attempt before receiving a full solution.

### Small chunks
Keep explanations focused.

### Immediate action
After feedback, present a next question or retry.

### Visible progress
Student should always know:
- what they are learning
- why they are doing it
- what happens next

### Gamified, but only with evidence
Progress should be motivating enough to bring learners back daily, and every reward must point at real learning. Streaks count days with a solo correct answer, never logins. Milestones need real mastery. Strength meters come from the learner model and fade without practice, so reviews feel timely rather than arbitrary. No points, XP or level-ups for activity, clicks or time spent.

---

## Example session

```text
Recursion
━━━━━━━━━━━━━━━━━━━━

You understand:
✓ Functions
✓ Parameters

We're working on:
→ Base cases

Question:
What will this function return?

[ answer box ]

Need help?
[ Hint ]

Confidence:
○ Low  ○ Medium  ○ High
```

After failure:

```text
Not quite.

Your recursive call is correct, but the function has no
condition that stops the recursion.

Let's isolate that idea.

[ Try a smaller example ]
```

---

## Accessibility
MVP:
- keyboard navigation
- readable typography
- mobile responsive
- screen-reader-friendly labels
- sufficient contrast
- avoid color-only meaning
