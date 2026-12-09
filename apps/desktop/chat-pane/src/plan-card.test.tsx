import { describe, expect, test } from "bun:test"
import { renderToStaticMarkup } from "react-dom/server"
import { ChatColumn, planAfter, type ColumnState } from "./chat-pane"
import { loadChat, loadPlan, type ChatMessage, type Goal, type Invoke, type PlanCard, type PlanView } from "./host"
import { PlanCanvas, PlanRef, barStep, gapPill, masteryStep, planRefMeta, readinessText } from "./plan-card"
import { GoalHeader } from "./setup-card"

const T = "2026-12-09T10:00:00Z"
const card: PlanCard = { id: 9, kind: "plan", state: "shown", created: T }
const noop = () => undefined

const view: PlanView = {
  courseId: "c1",
  measuredPercent: 48,
  measuredLabel: "48%",
  selfRated: { value: 3, label: "Getting there" },
  targetPercent: 70,
  targetGrade: "A",
  grade: "D",
  gapPoints: 22,
  verdict: "You are 22 points short of an A.",
  selfRatingNote: "You rated yourself higher than the diagnostic measured.",
  topics: [
    { name: "Probability", mastery: "developing", weightPercent: 30 },
    { name: "Regression", mastery: "unknown", weightPercent: 20 },
  ],
  hoursPerWeek: 6,
  daysLeft: 40,
  plan: [
    { dayLabel: "Mon", topic: "Regression", task: "Work through least squares examples", minutes: 45 },
    { dayLabel: "Wed", topic: "Probability", task: "Practise conditional probability", minutes: 60 },
  ],
  totalMinutes: 105,
}
const unmeasured: PlanView = { ...view, measuredPercent: null, measuredLabel: "Not measured yet", grade: null, gapPoints: null, verdict: "Take the diagnostic to see where you stand.", selfRatingNote: null }

const canvas = (v: PlanView | null) => renderToStaticMarkup(<PlanCanvas card={card} view={v} notice={null} onClose={noop} />)

const isHandler = (value: unknown): value is () => void => typeof value === "function"

function fakeInvoke(answers: Record<string, unknown>) {
  const calls: { command: string; args: Record<string, unknown> | undefined }[] = []
  const invoke: Invoke = (command, args) => {
    calls.push({ command, args })
    return command in answers ? Promise.resolve(answers[command]) : Promise.reject(new Error(`unexpected ${command}`))
  }
  return { invoke, calls }
}

describe("plan canvas", () => {
  test("renders plan_view: measured, verdict, self-rating note, topics, week items and total", () => {
    const html = canvas(view)
    expect(html).toContain('<p class="setup-kicker">Readiness and plan</p>')
    expect(html).toContain("Where you stand")
    expect(html).toContain("48%")
    expect(html).toContain("You are 22 points short of an A.")
    expect(html).toContain("You rated yourself higher than the diagnostic measured.")
    expect(html).toContain("Getting there")
    expect(html).toContain("70% · A")
    expect(html).toContain("Probability")
    expect(html).toContain("30% of exam")
    expect(html).toContain("Developing")
    expect(html).toContain("Work through least squares examples")
    expect(html).toContain("Mon")
    expect(html).toContain("45 min")
    expect(html).toContain("Total 1 h 45 min")
    expect(html).toContain('data-measured-step="50"')
    expect(html).toContain('data-target-step="70"')
  })
  test("mastery reads as text with an ordered 4-step meter", () => {
    const html = canvas(view)
    expect(html).toContain('role="meter"')
    expect(html).toContain('aria-valuenow="2"')
    expect(html).toContain('aria-valuenow="0"')
    expect(masteryStep("mastered")).toBe(4)
    expect(masteryStep("Proficient")).toBe(3)
    expect(masteryStep("odd")).toBe(0)
  })
  test("not measured: the canvas says so and draws no measured bar", () => {
    const html = canvas(unmeasured)
    expect(html).toContain("Not measured yet")
    expect(html).not.toContain("data-measured-step")
    expect(html).not.toContain("points below your target")
  })
  test("no hours per week: the week shows the empty state", () => {
    const html = canvas({ ...view, hoursPerWeek: null, plan: [], totalMinutes: 0 })
    expect(html).toContain("Set your hours per week to get a plan")
    expect(html).not.toContain("Total ")
  })
  test("gap pill: points to go, on target, not measured", () => {
    expect(gapPill(22)).toEqual({ tone: "gap", text: "22 pts to target" })
    expect(gapPill(0)).toEqual({ tone: "on-target", text: "On target" })
    expect(gapPill(null)).toEqual({ tone: "unmeasured", text: "Not measured yet" })
    expect(canvas(view)).toContain("22 pts to target")
    expect(canvas({ ...view, gapPoints: 0 })).toContain("On target")
    expect(canvas(unmeasured)).toMatch(/data-tone="unmeasured"[^>]*>.*Not measured yet/)
  })
  test("start today's session is disabled when start_today is not wired", () => {
    const html = canvas(view)
    expect(html).toMatch(/<button[^>]*disabled[^>]*>.*Start today&#x27;s session/)
    expect(html).not.toContain("Coming next")
  })
  test("loading: says so while plan_view is read", () => {
    expect(canvas(null)).toContain("Loading your plan")
  })
  test("bar steps are rounded to 5 and kept in range", () => {
    expect(barStep(48)).toBe(50)
    expect(barStep(-3)).toBe(0)
    expect(barStep(140)).toBe(100)
  })
})

describe("plan in the thread and header", () => {
  test("the thread row names measured and target", () => {
    expect(planRefMeta(view)).toBe("Readiness and plan · Measured 48% · target 70%")
    expect(planRefMeta(unmeasured)).toBe("Readiness and plan · Not measured yet · target 70%")
    expect(renderToStaticMarkup(<PlanRef view={view} onOpen={noop} />)).toContain("Measured 48% · target 70%")
  })
  test("the thread row carries the plan's gauge icon", () => {
    expect(renderToStaticMarkup(<PlanRef view={view} onOpen={noop} />)).toMatch(/<span class="chat-card-ref-icon" aria-hidden="true"><svg[^>]*lucide-gauge/)
  })
  test("the mastery legend runs to Mastered", () => {
    expect(canvas(view)).toContain("Not tested → Introduced → Developing → Proficient → Mastered")
  })
  test("clicking the thread row opens the canvas for that card", () => {
    const opened: number[] = []
    const element = PlanRef({ view, onOpen: () => { opened.push(card.id) } })
    const props: unknown = element.props
    const onClick = typeof props === "object" && props !== null && "onClick" in props ? props.onClick : null
    if (!isHandler(onClick)) throw new Error("no click handler")
    onClick()
    expect(opened).toEqual([9])
  })
  test("a plan card message renders its row in the chat column", () => {
    const messages: ChatMessage[] = [{ id: 1, role: "agent", text: "Here is where you stand.", created: T, card, steps: [] }]
    const base: ColumnState = { loading: false, messages, pending: null, live: [], notice: null, error: null }
    const html = renderToStaticMarkup(<ChatColumn state={base} scopeLabel="STA111" draft="" onDraft={noop} onSend={noop} plan={view} />)
    expect(html).toContain("Readiness and plan · Measured 48% · target 70%")
  })
  test("goal header: X% of Y% when measured, else Not measured yet", () => {
    const goal: Goal = { title: "STA111", examDate: null, targetPercent: 70, targetGrade: "A", preparedness: 2, hoursPerWeek: 6 }
    const today = new Date(T)
    expect(readinessText(view)).toBe("48% of 70%")
    expect(readinessText(unmeasured)).toBeNull()
    expect(renderToStaticMarkup(<GoalHeader goal={goal} today={today} readiness={readinessText(view)} />)).toContain("Readiness: 48% of 70%")
    expect(renderToStaticMarkup(<GoalHeader goal={goal} today={today} readiness={readinessText(unmeasured)} />)).toContain("Readiness: Not measured yet")
  })
  test("See results finds the plan card that followed the diagnostic", () => {
    const diag: ChatMessage = { id: 1, role: "agent", text: "d", created: T, steps: [], card: { id: 4, kind: "diagnostic", state: "confirmed", created: T, payload: { concepts: [], status: "complete", total: 1, answered: 1, results: [] } } }
    const older: ChatMessage = { id: 0, role: "agent", text: "p", created: T, steps: [], card: { ...card, id: 2 } }
    const newer: ChatMessage = { id: 2, role: "agent", text: "p", created: T, steps: [], card }
    expect(planAfter([older, diag, newer], 4)).toBe(9)
    expect(planAfter([older, diag], 4)).toBeNull()
  })
})

describe("plan host calls", () => {
  test("loadPlan calls plan_view with the course id and parses its shape", async () => {
    const { invoke, calls } = fakeInvoke({ plan_view: { ...view, topics: [...view.topics, { name: 1 }] } })
    expect(await loadPlan(invoke, "c1")).toEqual(view)
    expect(calls).toEqual([{ command: "plan_view", args: { courseId: "c1" } }])
  })
  test("nulls survive and a malformed reply reads as null", async () => {
    expect(await loadPlan(fakeInvoke({ plan_view: unmeasured }).invoke, "c1")).toEqual(unmeasured)
    expect(await loadPlan(fakeInvoke({ plan_view: { courseId: "c1" } }).invoke, "c1")).toBeNull()
  })
  test("chat_view keeps shown plan cards and drops a plan card in another state", async () => {
    const { invoke } = fakeInvoke({ chat_view: { notice: null, messages: [
      { id: 1, role: "agent", text: "a", created: T, card: { id: 9, kind: "plan", state: "shown", created: T, payload: {} } },
      { id: 2, role: "agent", text: "b", created: T, card: { id: 10, kind: "plan", state: "proposed", created: T } },
    ] } })
    const { messages } = await loadChat(invoke, "c1")
    expect(messages[0]?.card).toEqual(card)
    expect(messages[1]?.card).toBeNull()
  })
})
