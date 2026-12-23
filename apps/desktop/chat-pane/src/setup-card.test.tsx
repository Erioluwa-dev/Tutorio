import { describe, expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { renderToStaticMarkup } from "react-dom/server"
import { ChatColumn, type ColumnState } from "./chat-pane"
import type { ChatCard, ChatMessage, Invoke, Goal } from "./host"
import { CardSummary, GoalHeader, SetupCanvas, confirmSetup, daysLeft, dismissSetup, draftFrom, goalText, gradeFor, payloadFrom, type SetupDraft } from "./setup-card"

const T = "2026-12-09T10:00:00Z"
const proposed: ChatCard = { id: 7, kind: "setup", payload: { examDate: "2027-01-14", targetPercent: 65, preparedness: 2, hoursPerWeek: 9 }, state: "proposed", created: T }
const noop = () => undefined

function fakeInvoke(answer: (command: string) => Promise<unknown>) {
  const calls: { command: string; args: Record<string, unknown> | undefined }[] = []
  const invoke: Invoke = (command, args) => {
    calls.push({ command, args })
    return answer(command)
  }
  return { invoke, calls }
}

const canvas = (draft: SetupDraft, extra: { busy?: boolean; notice?: string | null } = {}) =>
  renderToStaticMarkup(
    <SetupCanvas card={proposed} courseTitle="STA111 Descriptive Statistics" draft={draft} busy={extra.busy ?? false} notice={extra.notice ?? null}
      examFromCourse onDraft={noop} onConfirm={noop} onDismiss={noop} />,
  )

describe("setup canvas", () => {
  test("a proposed card renders prefilled from the agent's payload", () => {
    const html = canvas(draftFrom(proposed.payload))
    expect(html).toContain("Exam setup")
    expect(html).toContain("Set up STA111 Descriptive Statistics")
    expect(html).toContain("Needs your OK")
    expect(html).toContain("From your course")
    expect(html).toMatch(/type="date"[^>]*value="2027-01-14"|value="2027-01-14"[^>]*type="date"/)
    expect(html).toMatch(/value="65"/)
    expect(html).toContain("Grade B")
    expect(html).toMatch(/role="radio" aria-checked="true"[^>]*>.*?Shaky/)
    expect(html).toContain("Haven&#x27;t started")
    expect(html).toContain("Exam-ready")
    expect(html).toMatch(/<strong>9<\/strong>/)
    expect(html).toContain(">Confirm<")
    expect(html).toContain(">Dismiss<")
  })

  test("edits change the payload sent to confirm", async () => {
    const draft: SetupDraft = { ...draftFrom(proposed.payload), examDate: "2027-02-01", target: "72", preparedness: 4, hours: 12 }
    const { invoke, calls } = fakeInvoke(() => Promise.resolve({ messages: [], notice: null, study: null }))
    const outcome = await confirmSetup(invoke, proposed.id, draft)
    expect(outcome.ok).toBe(true)
    expect(calls).toEqual([{ command: "chat_card_confirm", args: { cardId: 7, payload: { examDate: "2027-02-01", targetPercent: 72, preparedness: 4, hoursPerWeek: 12 } } }])
  })

  test("a cleared exam date is sent as null; a bad target is caught before any call", async () => {
    expect(payloadFrom({ ...draftFrom(proposed.payload), examDate: "" })).toMatchObject({ examDate: null })
    const { invoke, calls } = fakeInvoke(() => Promise.resolve({}))
    const outcome = await confirmSetup(invoke, proposed.id, { ...draftFrom(proposed.payload), target: "0" })
    expect(outcome).toEqual({ ok: false, notice: "Set a target score between 1 and 100 percent." })
    expect(calls).toEqual([])
  })

  test("dismiss calls chat_card_dismiss with the card id", async () => {
    const { invoke, calls } = fakeInvoke(() => Promise.resolve({ messages: [], notice: null }))
    const outcome = await dismissSetup(invoke, proposed.id)
    expect(outcome.ok).toBe(true)
    expect(calls).toEqual([{ command: "chat_card_dismiss", args: { cardId: 7 } }])
  })

  test("an Err from confirm becomes a notice and the card stays editable", async () => {
    const { invoke } = fakeInvoke(() => Promise.reject(new Error("This proposal was dismissed. Ask your study agent for a new one.")))
    const outcome = await confirmSetup(invoke, proposed.id, draftFrom(proposed.payload))
    expect(outcome).toEqual({ ok: false, notice: "This proposal was dismissed. Ask your study agent for a new one." })
    const html = canvas(draftFrom(proposed.payload), { notice: outcome.ok ? null : outcome.notice })
    expect(html).toContain('role="alert"')
    expect(html).toContain("This proposal was dismissed.")
    expect(html).not.toMatch(/<(input|button)[^>]*disabled/)
  })

  test("while a confirm is in flight the fields and actions are locked", () => {
    expect(canvas(draftFrom(proposed.payload), { busy: true })).toMatch(/<button[^>]*disabled[^>]*>Confirm/)
  })

  test("the derived grade follows the UNILAG scale at 39, 40, 69 and 70", () => {
    expect([39, 40, 44, 45, 50, 60, 69, 70].map(gradeFor)).toEqual(["F", "E", "E", "D", "C", "B", "B", "A"])
    expect(canvas({ ...draftFrom(proposed.payload), target: "39" })).toContain("Grade F")
    expect(canvas({ ...draftFrom(proposed.payload), target: "40" })).toContain("Grade E")
    expect(canvas({ ...draftFrom(proposed.payload), target: "69" })).toContain("Grade B")
    expect(canvas({ ...draftFrom(proposed.payload), target: "70" })).toContain("Grade A")
  })
})

describe("cards in the thread", () => {
  const agent = (card: ChatCard): ChatMessage => ({ id: 2, role: "agent", text: "I proposed a goal.", created: T, card, steps: [] })
  const base: ColumnState = { loading: false, messages: [], pending: null, live: [], notice: null, error: null }
  const thread = (card: ChatCard) =>
    renderToStaticMarkup(<ChatColumn state={{ ...base, messages: [agent(card)] }} scopeLabel="STA111" draft="" onDraft={noop} onSend={noop} onOpenCard={noop} />)

  test("a proposed card shows a row that opens it, unless it is the card being worked on", () => {
    expect(thread(proposed)).toContain("Waiting for your OK")
    const state = { ...base, messages: [agent(proposed)] }
    const html = renderToStaticMarkup(<ChatColumn state={state} scopeLabel="STA111" draft="" onDraft={noop} onSend={noop} cardId={proposed.id} card={<p>The form</p>} />)
    expect(html).not.toContain("Waiting for your OK")
    expect(html.indexOf("The form")).toBeGreaterThan(html.indexOf("I proposed a goal."))
  })
  test("confirmed and dismissed cards render as one-line summaries", () => {
    const confirmed = renderToStaticMarkup(<CardSummary card={{ ...proposed, state: "confirmed", payload: { ...proposed.payload, targetPercent: 70 } }} />)
    expect(confirmed).toContain("Setup confirmed")
    expect(confirmed).toContain("14 Jan 2027")
    expect(confirmed).toContain("Target 70% · A")
    expect(renderToStaticMarkup(<CardSummary card={{ ...proposed, state: "dismissed" }} />)).toContain("Setup dismissed")
    expect(thread({ ...proposed, state: "confirmed" })).toContain("Setup confirmed")
    expect(thread({ ...proposed, state: "confirmed" })).not.toContain("chat-card-ref")
  })
})

describe("setup semantics", () => {
  test("the read-only course is a labelled group, not a labelled paragraph", () => {
    const html = canvas(draftFrom(proposed.payload))
    expect(html).toMatch(/<div class="setup-field" role="group" aria-labelledby="([^"]+)-course-l">/)
    expect(html).not.toMatch(/<p class="setup-static" aria-labelledby/)
  })
})

describe("goal header", () => {
  const today = new Date("2026-12-09T10:00:00Z")
  const goal: Goal = { title: "STA111", examDate: "2027-01-14", targetPercent: 70, targetGrade: "A", preparedness: 3, hoursPerWeek: 9 }
  test("one line: the target until something is measured, then how ready; always the days left", () => {
    expect(goalText(goal, today, null, null)).toBe("Target 70%, 36 days left")
    expect(goalText(goal, today, null, 48)).toBe("48% ready, 36 days left")
    expect(goalText({ ...goal, examDate: null }, today, null, 0)).toBe("0% ready, no exam date yet")
    expect(goalText(goal, today, { answered: 1, total: 3 }, 48)).toBe("Measuring, 1 of 3")
  })
  test("days left counts calendar days and handles today", () => {
    expect(daysLeft("2026-12-10", today)).toBe(1)
    expect(daysLeft("2026-12-09", today)).toBe(0)
  })
  test("a button that says whether the plan is open; the ring is filled only by a measured result", () => {
    const measured = renderToStaticMarkup(<GoalHeader goal={goal} today={today} measuredPercent={50} open onToggle={noop} />)
    expect(measured).toContain('aria-expanded="true"')
    expect(measured).toContain('stroke-dasharray="25.1 50.3"')
    const none = renderToStaticMarkup(<GoalHeader goal={goal} today={today} onToggle={noop} />)
    expect(none).toContain('aria-expanded="false"')
    expect(none).not.toContain("chat-goal-ring-fill")
  })
})

test("every step the plan bar can carry has a width rule", () => {
  const css = readFileSync(join(import.meta.dir, "chat-pane.css"), "utf8")
  for (let step = 0; step <= 100; step += 5) {
    expect(css).toContain(`.plan-bar[data-measured-step="${String(step)}"] { --plan-m: ${String(step)}%; }`)
    expect(css).toContain(`.plan-bar[data-target-step="${String(step)}"] { --plan-t: ${String(step)}%; }`)
  }
})
