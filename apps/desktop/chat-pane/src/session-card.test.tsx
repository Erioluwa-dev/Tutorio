import { describe, expect, test } from "bun:test"
import { renderToStaticMarkup } from "react-dom/server"
import { ChatColumn, type ColumnState } from "./chat-pane"
import { advance, checkAndReload, checkAnswer, sessionFor, startDiagnostic, type DiagnosticSession } from "./diagnostic-card"
import { loadChat, loadQuestion, toDeadline, type ChatMessage, type DiagnosticQuestion, type Invoke, type SessionCard, type SessionKind } from "./host"
import { PlanCanvas } from "./plan-card"
import { SessionCanvas, countdownText, isTimeUp, openToday, sessionSummaryText, takesOver } from "./session-card"

const T = "2026-12-09T10:00:00Z"
const noop = () => undefined
const NOW = Date.UTC(2026, 11, 9, 10, 0, 0)

function proposedOf(kind: SessionKind): SessionCard {
  const title = kind === "mock" ? "Mock exam: Statistics" : kind === "today" ? "Hypothesis tests" : "Practice: Regression"
  return {
    id: 21, kind: "session", state: "proposed", created: T,
    payload: { sessionKind: kind, topic: "Regression", title, minutes: 45, activityId: "a1", status: null, total: 0, answered: 0, results: [], deadline: null },
  }
}
const activeOf = (kind: SessionKind, deadline: number | null = null): SessionCard => {
  const p = proposedOf(kind)
  return { ...p, state: "confirmed", payload: { ...p.payload, status: "active", total: 2, answered: 0, deadline } }
}

const q0: DiagnosticQuestion = { index: 0, total: 2, concept: "Regression", prompt: "Slope of y = 2x + 1?", options: ["1", "2", "3"], kind: "choice", deadline: null }
const q1: DiagnosticQuestion = { index: 1, total: 2, concept: "Regression", prompt: "Intercept of y = 2x + 1?", options: null, kind: "number", deadline: null }

function fakeInvoke(answer: (command: string, args: Record<string, unknown> | undefined) => Promise<unknown>) {
  const calls: { command: string; args: Record<string, unknown> | undefined }[] = []
  const invoke: Invoke = (command, args) => {
    calls.push({ command, args })
    return answer(command, args)
  }
  return { invoke, calls }
}

const canvas = (card: SessionCard, session: DiagnosticSession | null, notice: string | null = null) =>
  renderToStaticMarkup(
    <SessionCanvas card={card} session={session} busy={false} notice={notice} now={NOW}
      onStart={noop} onDismiss={noop} onAnswer={noop} onCheck={noop} onNext={noop} onClose={noop} />,
  )

describe("proposed session", () => {
  test("renders its kicker, title, topic and minutes by kind, with Start and Dismiss", () => {
    const today = canvas(proposedOf("today"), null)
    expect(today).toContain("Today&#x27;s session")
    expect(today).toContain("Hypothesis tests")
    expect(today).toContain("Topic: Regression")
    expect(today).toContain("45 min")
    expect(today).toContain(">Dismiss<")
    expect(today).toContain("Start</button>")
    expect(today).not.toContain("Timed.")
    expect(canvas(proposedOf("practice"), null)).toContain(">Practice<")
    const mock = canvas(proposedOf("mock"), null)
    expect(mock).toContain(">Mock exam<")
    expect(mock).toContain("Timed. No hints or feedback until you finish.")
  })

  test("Start confirms with no payload, then reads the first question", async () => {
    const card = activeOf("practice")
    const { invoke, calls } = fakeInvoke((command) => Promise.resolve(command === "chat_card_confirm"
      ? { messages: [{ id: 1, role: "agent", text: "Go.", created: T, card, steps: [] }], notice: null }
      : q0))
    const outcome = await startDiagnostic(invoke, 21)
    expect(calls).toEqual([{ command: "chat_card_confirm", args: { cardId: 21 } }, { command: "diagnostic_current", args: { cardId: 21 } }])
    expect(outcome.ok && outcome.result.messages[0]?.card?.kind).toBe("session")
    expect(outcome.ok && outcome.question?.prompt).toBe(q0.prompt)
  })
})

describe("answering", () => {
  test("practice shows feedback like the diagnostic", async () => {
    const { invoke } = fakeInvoke(() => Promise.resolve({ correct: false, expected: "2", explanation: "The coefficient of x.", next: q1 }))
    const outcome = await checkAnswer(invoke, { ...sessionFor(21, q0), answer: "3" })
    if (!outcome.ok) throw new Error(outcome.notice)
    const html = canvas(activeOf("practice"), outcome.session)
    expect(html).toContain("Not quite. The answer is B. 2.")
    expect(html).toContain("The coefficient of x.")
    expect(html).toContain("Next")
  })

  test("a mock hides feedback until the final answer, then shows the marks and results", async () => {
    const card = activeOf("mock", NOW + 600_000)
    const first = fakeInvoke(() => Promise.resolve({ correct: null, expected: null, explanation: null, next: q1 }))
    const saved = await checkAnswer(first.invoke, { ...sessionFor(21, q0), answer: "3" })
    if (!saved.ok) throw new Error(saved.notice)
    const mid = canvas(card, saved.session)
    expect(mid).toContain(">Saved<")
    expect(mid).toContain("Next")
    expect(mid).not.toContain("Correct")
    expect(mid).not.toContain("Not quite")
    expect(mid).not.toContain("Marked by code")
    expect(mid).not.toContain("diag-feedback")

    const last = fakeInvoke(() => Promise.resolve({ correct: true, expected: 1, explanation: "Where x is 0.", next: null }))
    const marked = await checkAnswer(last.invoke, { ...sessionFor(21, q1), answer: "1" })
    if (!marked.ok) throw new Error(marked.notice)
    const final = canvas(card, marked.session)
    expect(final).toContain("Correct.")
    expect(final).toContain("See results")

    const done: SessionCard = { ...card, payload: { ...card.payload, status: "complete", answered: 2, results: [
      { concept: "Regression", prompt: "a", answer: "3", correct: false, expected: "2", verdict: "" },
      { concept: "Regression", prompt: "b", answer: "1", correct: true, expected: 1, verdict: "" },
    ] } }
    const results = canvas(done, advance(marked.session))
    expect(results).toContain("1 of 2 correct")
    expect(results).toContain("Not quite")
  })

  test("an answer after the deadline is refused with a notice", async () => {
    const { invoke } = fakeInvoke(() => Promise.reject(new Error("Time is up. Your mock was marked.")))
    const outcome = await checkAnswer(invoke, { ...sessionFor(21, q0), answer: "2" })
    expect(outcome).toEqual({ ok: false, notice: "Time is up. Your mock was marked." })
    expect(isTimeUp(outcome.ok ? "" : outcome.notice)).toBe(true)
    expect(canvas(activeOf("mock", NOW - 1000), sessionFor(21, q0), "Time is up. Your mock was marked.")).toContain('role="alert">Time is up. Your mock was marked.')
  })
})

describe("countdown", () => {
  test("formats mm:ss left and hits Time is up at 0", () => {
    expect(countdownText(NOW + 65_000, NOW)).toBe("01:05 left")
    expect(countdownText(NOW + 59_500, NOW)).toBe("01:00 left")
    expect(countdownText(NOW + 1000, NOW)).toBe("00:01 left")
    expect(countdownText(NOW, NOW)).toBe("Time is up")
    expect(countdownText(NOW - 5000, NOW)).toBe("Time is up")
  })

  test("a deadline in epoch seconds is read on the Date.now() millisecond scale", async () => {
    const seconds = Math.floor(Date.now() / 1000) + 1800
    expect(toDeadline(seconds)).toBe(seconds * 1000)
    expect(toDeadline(seconds * 1000)).toBe(seconds * 1000)
    const { invoke } = fakeInvoke(() => Promise.resolve({ ...q0, deadline: seconds }))
    const question = await loadQuestion(invoke, 21)
    const ms = question?.deadline ?? 0
    expect(Math.abs(ms - Date.now() - 1_800_000)).toBeLessThan(5000)
  })

  test("an active mock shows the countdown from the question's deadline; untimed sessions show none", () => {
    const live = sessionFor(21, { ...q0, deadline: NOW + 125_000 })
    expect(canvas(activeOf("mock"), live)).toContain("02:05 left")
    expect(canvas(activeOf("mock", NOW - 1), sessionFor(21, q0))).toContain("Time is up")
    expect(canvas(activeOf("practice"), sessionFor(21, q0))).not.toContain("session-countdown")
  })

  test("the countdown is marked urgent in its last minute only, and not once time is up", () => {
    expect(canvas(activeOf("mock"), sessionFor(21, { ...q0, deadline: NOW + 125_000 }))).not.toContain("data-urgent")
    expect(canvas(activeOf("mock"), sessionFor(21, { ...q0, deadline: NOW + 60_000 }))).toContain("data-urgent")
    const over = canvas(activeOf("mock", NOW - 1), sessionFor(21, q0))
    expect(over).toContain("data-over")
    expect(over).not.toContain("data-urgent")
  })
})

describe("thread rows", () => {
  const column = (cards: SessionCard[]) => {
    const messages: ChatMessage[] = cards.map((card, i) => ({ id: i + 1, role: "agent", text: "Here.", created: T, card, steps: [] }))
    const state: ColumnState = { loading: false, messages, pending: null, live: [], notice: null, error: null }
    return renderToStaticMarkup(<ChatColumn state={state} scopeLabel="STA111" draft="" onDraft={noop} onSend={noop} />)
  }

  test("only a started mock takes over the pane", () => {
    expect(takesOver(activeOf("mock"))).toBe(true)
    expect(takesOver(proposedOf("mock"))).toBe(false)
    expect(takesOver(activeOf("practice"))).toBe(false)
  })

  test("proposed and active sessions read Kind · topic", () => {
    const html = column([proposedOf("practice"), { ...activeOf("mock"), id: 22 }])
    expect(html).toContain("Practice · Regression")
    expect(html).toContain("Waiting for you to start")
    expect(html).toContain("Mock · Regression")
    expect(html).toContain("0 of 2 answered")
  })

  test("after an answer the thread is re-read, so the row counts it (no message event follows a session answer)", async () => {
    const card = activeOf("today")
    const after: SessionCard = { ...card, payload: { ...card.payload, answered: 1 } }
    const { invoke, calls } = fakeInvoke((command) => command === "diagnostic_answer"
      ? Promise.resolve({ correct: true, expected: "2", explanation: "", next: q1 })
      : Promise.resolve({ messages: [{ id: 1, role: "agent", text: "Here.", created: T, card: after, steps: [] }], notice: null }))
    const outcome = await checkAndReload(invoke, { ...sessionFor(card.id, q0), answer: "2" }, "c1")
    expect(calls.map((c) => c.command)).toEqual(["diagnostic_answer", "chat_view"])
    expect(calls[1]?.args).toEqual({ courseId: "c1" })
    expect(outcome.ok).toBe(true)
    const messages = outcome.messages ?? []
    expect(column(messages.flatMap((m) => (m.card?.kind === "session" ? [m.card] : [])))).toContain("1 of 2 answered")
  })

  test("a refused answer re-reads nothing; a failed re-read keeps the marked answer", async () => {
    const refused = fakeInvoke(() => Promise.reject(new Error("Answer the current question first.")))
    const r = await checkAndReload(refused.invoke, { ...sessionFor(21, q0), answer: "2" }, "c1")
    expect(r).toEqual({ ok: false, notice: "Answer the current question first.", messages: null })
    expect(refused.calls.map((c) => c.command)).toEqual(["diagnostic_answer"])
    const flaky = fakeInvoke((command) => command === "diagnostic_answer"
      ? Promise.resolve({ correct: true, expected: "2", explanation: "", next: q1 })
      : Promise.reject(new Error("storage")))
    const f = await checkAndReload(flaky.invoke, { ...sessionFor(21, q0), answer: "2" }, "c1")
    expect(f.ok && f.session.feedback?.correct).toBe(true)
    expect(f.messages).toBeNull()
  })

  test("complete sessions read N of M correct; mocks read N of M", () => {
    const results = [{ concept: "R", prompt: "p", answer: "a", correct: true, expected: "a", verdict: "" }, { concept: "R", prompt: "q", answer: "b", correct: false, expected: "c", verdict: "" }]
    const done = (kind: SessionKind): SessionCard => ({ ...activeOf(kind), payload: { ...activeOf(kind).payload, status: "complete", answered: 2, results } })
    expect(sessionSummaryText(done("practice"))).toBe("Practice · 1 of 2 correct")
    expect(sessionSummaryText(done("mock"))).toBe("Mock · 1 of 2")
    expect(sessionSummaryText(done("today"))).toBe("Today · 1 of 2 correct")
    expect(sessionSummaryText({ ...proposedOf("practice"), state: "dismissed" })).toBe("Practice dismissed · nothing changed")
    expect(column([done("mock")])).toContain("Mock · 1 of 2")
  })

  test("a session card survives chat_view and its item keys are never kept", async () => {
    const card = { ...activeOf("mock"), payload: { ...activeOf("mock").payload, deadline: 1_765_274_400, items: [{ prompt: "p", expected: "SECRET-KEY" }] } }
    const { invoke } = fakeInvoke(() => Promise.resolve({ messages: [{ id: 1, role: "agent", text: "Go.", created: T, card, steps: [] }], notice: null }))
    const view = await loadChat(invoke, "c1")
    const parsed = view.messages[0]?.card
    expect(parsed?.kind === "session" && parsed.payload.deadline).toBe(1_765_274_400_000)
    expect(JSON.stringify(view)).not.toContain("SECRET-KEY")
  })
})

describe("start today's session", () => {
  test("the plan's button is enabled once start_today is wired and calls it", () => {
    const html = renderToStaticMarkup(<PlanCanvas view={null} notice={null} onClose={noop} onStartToday={noop} />)
    expect(html).toMatch(/<button type="button" class="setup-primary plan-start">.*Start today&#x27;s session/)
    expect(html).not.toContain("Coming next")
  })

  test("success returns the confirmed session card, which opens in the conversation", async () => {
    const card = activeOf("today")
    const { invoke, calls } = fakeInvoke(() => Promise.resolve(card))
    const outcome = await openToday(invoke, "c1")
    expect(calls).toEqual([{ command: "start_today", args: { courseId: "c1" } }])
    if (!outcome.ok) throw new Error(outcome.notice)
    expect(outcome.card.id).toBe(21)
    const html = canvas(outcome.card, null)
    expect(html).toContain("Today&#x27;s session")
    expect(html).toContain("Loading your question")
  })

  test("an Err becomes the plan's notice", async () => {
    const { invoke } = fakeInvoke(() => Promise.reject(new Error("No plan yet. Set your weekly study hours first.")))
    const outcome = await openToday(invoke, "c1")
    expect(outcome).toEqual({ ok: false, notice: "No plan yet. Set your weekly study hours first." })
    const html = renderToStaticMarkup(<PlanCanvas view={null} notice={outcome.ok ? null : outcome.notice} onClose={noop} onStartToday={noop} />)
    expect(html).toContain('role="alert">No plan yet. Set your weekly study hours first.')
  })
})
