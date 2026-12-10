import { describe, expect, test } from "bun:test"
import { renderToStaticMarkup } from "react-dom/server"
import { ChatColumn, type ColumnState } from "./chat-pane"
import { DiagnosticCanvas } from "./diagnostic-card"
import { loadChat, toPlanView, type ChatCard, type Invoke } from "./host"
import { PlanCanvas } from "./plan-card"
import { SessionCanvas } from "./session-card"
import { SetupCanvas, draftFrom } from "./setup-card"

// Card payloads come from the agent's tool calls through chat.rs: treat them as untrusted. Whatever they hold, the
// thread renders and the message text shows; a card that cannot be read is dropped, leaving a plain text bubble.
const T = "2026-12-10T10:00:00Z"
const noop = () => undefined

const payloads: Record<string, unknown> = {
  missing: undefined,
  null: null,
  empty: {},
  array: [],
  text: "payload",
  wrongTypes: { examDate: 5, targetPercent: "70", preparedness: null, hoursPerWeek: [], concepts: "Mean", sessionKind: 3, topic: {}, title: 9, minutes: "20", total: "3", answered: -1, results: "none", status: "done", deadline: "soon" },
  extra: { examDate: null, targetPercent: 70, preparedness: 2, hoursPerWeek: 6, concepts: ["Mean"], sessionKind: "today", topic: "Mean", title: "Mean practice", minutes: 20, injected: "<script>alert(1)</script>", items: [{ answer: "secret" }] },
  badResults: { concepts: ["Mean"], status: "complete", total: 2, answered: 2, results: [null, {}, { concept: 1 }, { concept: "Mean", prompt: "p", correct: "yes" }] },
}
const kinds = ["setup", "diagnostic", "session", "plan", "roadmap", 7, null]
const states = ["proposed", "confirmed", "dismissed", "shown", "bogus", undefined]

function cardsFor(kind: unknown): unknown[] {
  return Object.entries(payloads).flatMap(([, payload]) => states.map((state) => ({ id: 5, kind, payload, state, created: T })))
}

const reply = (card: unknown) => ({
  messages: [
    { id: 1, role: "learner", text: "Plan my week", created: T, card: null, steps: [] },
    { id: 2, role: "agent", text: "Here is what I propose.", created: T, card, steps: [{ title: "Read your course", detail: "", state: "done" }, { title: 3 }, null] },
  ],
  notice: null,
})

const invokeWith = (value: unknown): Invoke => () => Promise.resolve(value)
const base: ColumnState = { loading: false, messages: [], pending: null, live: [], notice: null, error: null }

function renderThread(state: Partial<ColumnState>): string {
  return renderToStaticMarkup(<ChatColumn state={{ ...base, ...state }} scopeLabel="STA111" draft="" onDraft={noop} onSend={noop} />)
}

/** The canvas the pane would open for this card, drawn with no session yet and with a plan view that may be junk. */
function renderCanvas(card: ChatCard, plan: unknown): string {
  const handlers = { onStart: noop, onDismiss: noop, onAnswer: noop, onCheck: noop, onNext: noop, onClose: noop }
  switch (card.kind) {
    case "setup":
      return renderToStaticMarkup(<SetupCanvas card={card} courseTitle="STA111" draft={draftFrom(card.payload)} busy={false} notice={null} examFromCourse={false} onDraft={noop} onConfirm={noop} onDismiss={noop} />)
    case "diagnostic":
      return renderToStaticMarkup(<DiagnosticCanvas card={card} courseTitle="STA111" session={null} busy={false} notice={null} {...handlers} />)
    case "session":
      return renderToStaticMarkup(<SessionCanvas card={card} session={null} busy={false} notice={null} {...handlers} now={Date.parse(T)} />)
    case "plan":
      return renderToStaticMarkup(<PlanCanvas card={card} view={toPlanView(plan)} notice={null} onClose={noop} />)
  }
}

describe("the pane is never blank, whatever a card holds", () => {
  for (const kind of kinds) {
    test(`kind ${String(kind)}: every payload and state renders the thread, and any readable card its canvas`, async () => {
      let read = 0
      for (const card of cardsFor(kind)) {
        const view = await loadChat(invokeWith(reply(card)), "c1")
        expect(view.messages).toHaveLength(2)
        const html = renderThread({ messages: view.messages })
        expect(html).toContain("Plan my week")
        expect(html).toContain("Here is what I propose.")
        expect(html).not.toContain("<script>")
        const parsed = view.messages[1]?.card
        if (parsed) {
          read += 1
          for (const plan of [null, {}, { courseId: "c1", measuredLabel: "48%", targetPercent: 70, targetGrade: "A", verdict: "v", plan: [null, { minutes: "x" }], topics: "t" }]) {
            expect(renderCanvas(parsed, plan).length).toBeGreaterThan(0)
          }
        }
      }
      // Only the known kinds with a usable payload survive parsing; junk never reaches a renderer.
      if (kind === "roadmap" || typeof kind !== "string") expect(read).toBe(0)
      else expect(read).toBeGreaterThan(0)
    })
  }

  test("a reply that is not a view at all leaves an empty thread, not an error", async () => {
    for (const junk of [null, "text", 42, [], { messages: "no" }, { messages: [null, 1, { id: "x" }] }]) {
      const view = await loadChat(invokeWith(junk), null)
      expect(view.messages).toEqual([])
      expect(renderThread({ messages: view.messages })).toContain("chat-greeting")
    }
  })

  test("two sends in a row: the second reply's thread renders on top of the first", async () => {
    const first = await loadChat(invokeWith(reply(null)), null)
    const second = await loadChat(invokeWith({
      messages: [...reply(null).messages, { id: 3, role: "learner", text: "And a decile?", created: T, card: null, steps: [] }, { id: 4, role: "agent", text: "A tenth of the data.", created: T, card: null, steps: [] }],
      notice: null,
    }), null)
    expect(renderThread({ messages: first.messages, pending: "And a decile?" })).toContain("And a decile?")
    const html = renderThread({ messages: second.messages })
    expect(html).toContain("Here is what I propose.")
    expect(html).toContain("A tenth of the data.")
    expect(html).not.toMatch(/<textarea[^>]*disabled/)
  })

  test("a pending send offers Stop in place of Send; without a pending send there is no Stop", () => {
    const pending = renderToStaticMarkup(<ChatColumn state={{ ...base, pending: "Explain skewness" }} scopeLabel="General" draft="" onDraft={noop} onSend={noop} onStop={noop} />)
    expect(pending).toContain('aria-label="Stop"')
    expect(pending).not.toContain('aria-label="Send"')
    expect(pending).toMatch(/<button[^>]*type="button"[^>]*aria-label="Stop"/)
    const idle = renderToStaticMarkup(<ChatColumn state={base} scopeLabel="General" draft="hi" onDraft={noop} onSend={noop} onStop={noop} />)
    expect(idle).toContain('aria-label="Send"')
    expect(idle).not.toContain('aria-label="Stop"')
  })
})
