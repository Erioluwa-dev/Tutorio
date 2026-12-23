import { describe, expect, test } from "bun:test"
import { renderToStaticMarkup } from "react-dom/server"
import { ChatColumn, followThread, type ColumnState } from "./chat-pane"
import { DiagnosticCanvas, advance, checkAnswer, expectedOption, measuringFor, sessionFor, startDiagnostic, verdictText, type DiagnosticSession } from "./diagnostic-card"
import { MESSAGE_EVENT, loadChat, type AnswerFeedback, type ChatMessage, type ChatView, type DiagnosticCard, type DiagnosticQuestion, type Invoke, type Listen } from "./host"
import { GoalHeader } from "./setup-card"

const T = "2026-12-09T10:00:00Z"
const noop = () => undefined

const proposed: DiagnosticCard = {
  id: 11, kind: "diagnostic", state: "proposed", created: T,
  payload: { concepts: ["Mean", "Median"], status: null, total: 0, answered: 0, results: [], assisted: false },
}
const activeCard: DiagnosticCard = { ...proposed, state: "confirmed", payload: { ...proposed.payload, status: "active", total: 3, answered: 1 } }
const q1: DiagnosticQuestion = { index: 1, total: 3, concept: "Median", prompt: "What is the median of 1, 3, 9?", options: ["1", "3", "9", "13"], kind: "choice" }
const q2: DiagnosticQuestion = { index: 2, total: 3, concept: "Mean", prompt: "Mean of 2 and 4?", options: null, kind: "number" }

function fakeInvoke(answer: (command: string, args: Record<string, unknown> | undefined) => Promise<unknown>) {
  const calls: { command: string; args: Record<string, unknown> | undefined }[] = []
  const invoke: Invoke = (command, args) => {
    calls.push({ command, args })
    return answer(command, args)
  }
  return { invoke, calls }
}

const canvas = (card: DiagnosticCard, session: DiagnosticSession | null, extra: { busy?: boolean; notice?: string | null } = {}) =>
  renderToStaticMarkup(
    <DiagnosticCanvas card={card} courseTitle="STA111" session={session} busy={extra.busy ?? false} notice={extra.notice ?? null}
      onStart={noop} onDismiss={noop} onAnswer={noop} onCheck={noop} onNext={noop} onClose={noop} />,
  )

describe("parsing", () => {
  test("a diagnostic card survives chat_view and its item keys are never kept", async () => {
    const card = {
      id: 11, kind: "diagnostic", state: "confirmed", created: T,
      payload: { concepts: ["Mean"], status: "active", total: 2, answered: 0, items: [{ prompt: "p", expected: "SECRET-KEY" }], results: [] },
    }
    const { invoke } = fakeInvoke(() => Promise.resolve({ messages: [{ id: 1, role: "agent", text: "Try this.", created: T, card, steps: [] }], notice: null }))
    const view = await loadChat(invoke, "c1")
    const parsed = view.messages[0]?.card
    expect(parsed?.kind).toBe("diagnostic")
    expect(JSON.stringify(view)).not.toContain("SECRET-KEY")
  })
})

describe("diagnostic canvas", () => {
  test("a proposed diagnostic offers Start diagnostic and Dismiss with its concepts", () => {
    const html = canvas(proposed, null)
    expect(html).toContain("Diagnostic · STA111 check-in")
    expect(html).toContain("Start diagnostic")
    expect(html).toContain(">Dismiss<")
    expect(html).toContain("<li>Mean</li>")
    expect(html).toContain("<li>Median</li>")
  })

  test("the current question renders without any key", () => {
    const html = canvas(activeCard, sessionFor(activeCard.id, q1))
    expect(html).toContain("Question 2 of 3")
    expect(html).toContain("Topic: Median")
    expect(html).toContain("What is the median of 1, 3, 9?")
    for (const l of ["A", "B", "C", "D"]) expect(html).toContain(`>${l}<`)
    expect(html).toContain(">Check<")
    expect(html).not.toContain("Correct answer")
    expect(html).not.toContain("The answer is")
    expect(html).not.toContain("Marked by code")
  })

  test("a typed question shows a text input when options are null", () => {
    const html = canvas(activeCard, sessionFor(activeCard.id, q2))
    expect(html).toMatch(/<input[^>]*inputMode="decimal"/)
    expect(html).not.toContain('role="radiogroup"')
  })

  test("Check sends the current question's index and the answer", async () => {
    const { invoke, calls } = fakeInvoke(() => Promise.resolve({ correct: true, expected: "3", explanation: "Middle value.", next: q2 }))
    const outcome = await checkAnswer(invoke, { ...sessionFor(activeCard.id, q1), answer: "3" })
    expect(calls).toEqual([{ command: "diagnostic_answer", args: { cardId: 11, index: 1, answer: "3" } }])
    expect(outcome.ok && outcome.session.feedback?.correct).toBe(true)
  })

  test("an empty answer is caught before any call", async () => {
    const { invoke, calls } = fakeInvoke(() => Promise.resolve({}))
    const outcome = await checkAnswer(invoke, sessionFor(activeCard.id, q1))
    expect(outcome.ok).toBe(false)
    expect(calls).toEqual([])
  })

  const marked = (feedback: AnswerFeedback, answer: string) => canvas(activeCard, { ...sessionFor(activeCard.id, q1), answer, feedback })

  test("an incorrect answer names the answer, tags both options and says it was marked by code", () => {
    const feedback: AnswerFeedback = { correct: false, expected: "3", explanation: "The median is the middle value.", next: q2 }
    expect(verdictText(q1, feedback)).toBe("Not quite. The answer is B. 3.")
    const html = marked(feedback, "9")
    expect(html).toContain("Not quite. The answer is B. 3.")
    expect(html).toContain("Your answer")
    expect(html).toContain("Correct answer")
    expect(html).toContain("The median is the middle value.")
    expect(html).toContain("Marked by code")
    expect(html).toContain("Next question")
  })

  test("a correct answer says Correct. and the last one offers See results", () => {
    const html = marked({ correct: true, expected: "3", explanation: "Middle value.", next: null }, "3")
    expect(html).toContain("Correct.")
    expect(html).not.toContain("Not quite")
    expect(html).toContain("See results")
  })

  test("an unmarked (mock) answer shows no Correct answer tag or key line, only Saved", () => {
    const choice = marked({ correct: null, expected: "3", explanation: "", next: q2 }, "9")
    expect(choice).toContain("Saved")
    expect(choice).not.toContain("Correct answer")
    expect(choice).not.toContain("data-correct")
    const typed = canvas(activeCard, { ...sessionFor(activeCard.id, q2), answer: "5", feedback: { correct: null, expected: 3, explanation: "", next: null } })
    expect(typed).toContain("Saved")
    expect(typed).not.toContain("Correct answer")
    expect(typed).not.toContain("diag-key")
  })

  test("expected may name the option by text, letter or position", () => {
    expect(expectedOption(["1", "3", "9"], "3")).toBe(1)
    expect(expectedOption(["1", "3", "9"], "c")).toBe(2)
    expect(expectedOption(["1", "3", "9"], 0)).toBe(0)
    expect(expectedOption(["1", "3", "9"], "7")).toBe(-1)
    expect(verdictText(q2, { correct: false, expected: 3, explanation: "", next: null })).toBe("Not quite. The answer is 3.")
  })

  test("Next moves to the question the marked answer brought back; after the last, the session finishes", () => {
    const answered: DiagnosticSession = { ...sessionFor(activeCard.id, q1), answer: "3", feedback: { correct: true, expected: "3", explanation: "", next: q2 } }
    const next = advance(answered)
    expect(next).toEqual({ cardId: 11, question: q2, answer: "", feedback: null, finished: false })
    expect(canvas(activeCard, next)).toContain("Question 3 of 3")
    const done = advance({ ...next, answer: "3", feedback: { correct: true, expected: 3, explanation: "", next: null } })
    expect(done.finished).toBe(true)
    expect(canvas(activeCard, done)).toContain("Diagnostic complete")
  })

  test("the last answer's feedback stays up after the comment's thread reload marks the card complete", () => {
    // The backend stores status complete with the last answer; the agent's comment then re-reads the thread.
    const reloaded: DiagnosticCard = { ...activeCard, payload: { ...activeCard.payload, status: "complete", answered: 3 } }
    const last: DiagnosticSession = { ...sessionFor(activeCard.id, q2), answer: "3", feedback: { correct: true, expected: 3, explanation: "", next: null } }
    const html = canvas(reloaded, last)
    expect(html).toContain("Question 3 of 3")
    expect(html).toContain("See results")
    expect(canvas(reloaded, advance(last))).toContain("Diagnostic complete")
  })

  test("the finished state shows the score and each concept's result", () => {
    const complete: DiagnosticCard = { ...activeCard, payload: { ...activeCard.payload, status: "complete", total: 2, answered: 2, results: [
      { concept: "Mean", prompt: "p", answer: "3", correct: true, expected: 3, verdict: "correct" },
      { concept: "Median", prompt: "p", answer: "9", correct: false, expected: "3", verdict: "incorrect" },
    ] } }
    const html = canvas(complete, null)
    expect(html).toContain("Diagnostic complete")
    expect(html).toContain("1 of 2 correct")
    expect(html).toContain("Not quite")
    expect(html).toContain(">Close<")
  })

  test("the options are one tab stop: the first until one is chosen, then the chosen one", () => {
    const stops = (html: string) => [...html.matchAll(/role="radio"[^>]*tabindex="(-?\d)"/gi)].map((m) => m[1])
    const open = sessionFor(activeCard.id, q1)
    const first = stops(canvas(activeCard, open))
    expect(first[0]).toBe("0")
    expect(first.filter((t) => t === "0").length).toBe(1)
    const second = q1.options?.[1] ?? ""
    expect(stops(canvas(activeCard, { ...open, answer: second })).indexOf("0")).toBe(1)
  })

  test("a diagnostic warns about chat help while open and says so once helped", () => {
    const open = canvas(activeCard, sessionFor(activeCard.id, q2))
    expect(open).toContain("Help from the chat means the topic you&#x27;re on won&#x27;t count")
    const helped = { ...activeCard, payload: { ...activeCard.payload, assisted: true } }
    expect(canvas(helped, sessionFor(activeCard.id, q2))).toContain("You had help from the chat")
    expect(canvas({ ...helped, payload: { ...helped.payload, status: "complete" } }, null)).toContain("You had help from the chat")
    expect(canvas({ ...proposed, payload: { ...proposed.payload, assisted: true } }, null)).not.toContain("readiness")
  })

  test("an Err from answer becomes a notice and the answer stays editable", async () => {
    const { invoke } = fakeInvoke(() => Promise.reject(new Error("That question was already answered.")))
    const session = { ...sessionFor(activeCard.id, q2), answer: "3" }
    const outcome = await checkAnswer(invoke, session)
    expect(outcome).toEqual({ ok: false, notice: "That question was already answered." })
    const html = canvas(activeCard, session, { notice: outcome.ok ? null : outcome.notice })
    expect(html).toContain('role="alert"')
    expect(html).toContain("That question was already answered.")
    expect(html).toMatch(/<input[^>]*value="3"/)
    expect(html).not.toMatch(/<input[^>]*readOnly/)
    expect(html).not.toMatch(/<button[^>]*disabled[^>]*>Check/)
  })

  test("Start confirms with no payload, then reads the first question", async () => {
    const { invoke, calls } = fakeInvoke((command) => Promise.resolve(command === "diagnostic_current" ? q1 : { messages: [], notice: null }))
    const outcome = await startDiagnostic(invoke, proposed.id)
    expect(calls).toEqual([{ command: "chat_card_confirm", args: { cardId: 11 } }, { command: "diagnostic_current", args: { cardId: 11 } }])
    expect(outcome.ok && outcome.question?.prompt).toBe(q1.prompt)
  })
})

describe("diagnostics in the thread and header", () => {
  const base: ColumnState = { loading: false, messages: [], pending: null, live: [], notice: null, error: null }
  const agent = (card: DiagnosticCard): ChatMessage => ({ id: 2, role: "agent", text: "Let's check where you are.", created: T, card, steps: [] })
  const thread = (card: DiagnosticCard) =>
    renderToStaticMarkup(<ChatColumn state={{ ...base, messages: [agent(card)] }} scopeLabel="STA111" draft="" onDraft={noop} onSend={noop} />)

  test("proposed and active diagnostics show a reference row", () => {
    expect(thread(proposed)).toContain("Diagnostic · STA111")
    expect(thread(proposed)).toContain("Waiting for you to start")
    expect(thread(activeCard)).toContain("1 of 3 answered")
  })

  test("a complete diagnostic is a one-line summary", () => {
    const complete: DiagnosticCard = { ...activeCard, payload: { ...activeCard.payload, status: "complete", total: 3, results: [
      { concept: "Mean", prompt: "p", answer: "a", correct: true, expected: "a", verdict: "" },
      { concept: "Median", prompt: "p", answer: "a", correct: true, expected: "a", verdict: "" },
      { concept: "Mode", prompt: "p", answer: "a", correct: false, expected: "b", verdict: "" },
    ] } }
    const html = thread(complete)
    expect(html).toContain("Diagnostic · 2 of 3 correct")
    expect(html).not.toContain("chat-card-ref")
  })

  test("the goal header reads Measuring, N of M while a diagnostic is active", () => {
    const goal = { title: "STA111", examDate: null, targetPercent: 70, targetGrade: "A", preparedness: 3, hoursPerWeek: 9 }
    const measuring = measuringFor(activeCard, sessionFor(activeCard.id, q1))
    expect(measuring).toEqual({ answered: 1, total: 3 })
    expect(renderToStaticMarkup(<GoalHeader goal={goal} today={new Date(T)} measuring={measuring} onToggle={noop} />)).toContain("Measuring, 1 of 3")
    expect(measuringFor(proposed, null)).toBeNull()
  })
})

describe("agent comments outside a send", () => {
  function fakeListen() {
    const box: { handler: ((event: { payload: unknown }) => void) | null; event: string; unlistened: number } = { handler: null, event: "", unlistened: 0 }
    const listen: Listen = (event, handler) => {
      box.event = event
      box.handler = handler
      return Promise.resolve(() => { box.unlistened += 1 })
    }
    return { listen, box, emit: (payload: unknown) => { box.handler?.({ payload }) } }
  }
  const settle = () => new Promise((resolve) => setTimeout(resolve, 0))

  test("a chat-message event for this course re-reads its thread; other courses are ignored", async () => {
    const { listen, box, emit } = fakeListen()
    const { invoke, calls } = fakeInvoke(() => Promise.resolve({ messages: [{ id: 5, role: "agent", text: "New comment.", created: T, card: null, steps: [] }], notice: null }))
    const views: ChatView[] = []
    const stop = followThread(listen, invoke, "c1", (v) => { views.push(v) })
    expect(box.event).toBe(MESSAGE_EVENT)
    emit({ courseId: "c2" })
    emit({ courseId: null })
    await settle()
    expect(calls).toEqual([])
    emit({ courseId: "c1" })
    await settle()
    expect(calls).toEqual([{ command: "chat_view", args: { courseId: "c1" } }])
    expect(views[0]?.messages[0]?.text).toBe("New comment.")
    stop()
    expect(box.unlistened).toBe(1)
    emit({ courseId: "c1" })
    await settle()
    expect(calls.length).toBe(1)
  })

  test("the listener is removed even if unmount comes before listen resolves", async () => {
    const { listen, box } = fakeListen()
    const { invoke } = fakeInvoke(() => Promise.resolve({}))
    followThread(listen, invoke, null, noop)()
    await settle()
    expect(box.unlistened).toBe(1)
  })
})
