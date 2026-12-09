import { describe, expect, test } from "bun:test"
import { renderToStaticMarkup } from "react-dom/server"
import { ChatColumn, toUIMessages, type ColumnState } from "./chat-pane"
import { loadChat, loadCourses, sendChat, type ChatMessage, type Invoke } from "./host"

const T = "2026-12-09T10:00:00Z"
const learner: ChatMessage = { id: 1, role: "learner", text: "What is a median?", created: T, card: null }
const agent: ChatMessage = { id: 2, role: "agent", text: "The middle value once the data is sorted.", created: T, card: null }

const base: ColumnState = { loading: false, messages: [], pending: null, notice: null, error: null }
const noop = () => undefined
const render = (state: Partial<ColumnState>, scope = "General") =>
  renderToStaticMarkup(<ChatColumn state={{ ...base, ...state }} scopeLabel={scope} draft="" onDraft={noop} onSend={noop} />)

/** Records every call and answers from a table, like window.__TAURI__.core.invoke. */
function fakeInvoke(answers: Record<string, unknown>) {
  const calls: { command: string; args: Record<string, unknown> | undefined }[] = []
  const invoke: Invoke = (command, args) => {
    calls.push({ command, args })
    return command in answers ? Promise.resolve(answers[command]) : Promise.reject(new Error(`unexpected ${command}`))
  }
  return { invoke, calls }
}

describe("chat column states", () => {
  test("empty: a greeting that names the conversation, no message list", () => {
    const html = render({}, "STA111")
    expect(html).toContain("study agent")
    expect(html).toContain("STA111")
    expect(html).not.toContain("an-message-list")
  })
  test("loading: says so instead of the greeting", () => {
    const html = render({ loading: true })
    expect(html).toContain("Loading your conversation")
  })
  test("reply: learner and agent messages both show", () => {
    const html = render({ messages: [learner, agent] })
    expect(html).toContain("What is a median?")
    expect(html).toContain("The middle value once the data is sorted.")
  })
  test("pending: the sent text shows, the composer is locked and the wait is announced", () => {
    const html = render({ messages: [learner, agent], pending: "And the mode?" })
    expect(html).toContain("And the mode?")
    expect(html).toContain("Your study agent is replying")
    expect(html).toMatch(/<textarea[^>]*disabled/)
    expect(html).toMatch(/<button[^>]*type="submit"[^>]*disabled/)
  })
  test("notice: the no-CLI fix message is shown as an alert", () => {
    const fix = "Claude Code isn't installed on this computer, so your study agent can't reply."
    const html = render({ messages: [learner], notice: fix })
    expect(html).toContain('role="alert"')
    // React escapes the apostrophes in markup.
    expect(html).toContain(fix.replaceAll("'", "&#x27;"))
  })
  test("error: a failed send is shown as an alert", () => {
    const html = render({ error: "Tutorio could not access your conversations." })
    expect(html).toContain('role="alert"')
    expect(html).toContain("Tutorio could not access your conversations.")
  })
  test("an empty canvas slot sits beside the chat", () => {
    expect(render({})).toContain('data-slot="canvas"')
  })
})

describe("messages for the chat", () => {
  test("learner turns are user messages and agent turns assistant messages, as text parts", () => {
    const ui = toUIMessages([learner, agent], null)
    expect(ui.map((m) => m.role)).toEqual(["user", "assistant"])
    expect(ui[1]?.parts).toEqual([{ type: "text", text: agent.text }])
  })
  test("a pending text is appended as the newest user message", () => {
    const ui = toUIMessages([learner], "Next?")
    expect(ui.at(-1)).toMatchObject({ role: "user", parts: [{ type: "text", text: "Next?" }] })
  })
})

describe("host calls", () => {
  test("sending calls chat_send with the course id and the text", async () => {
    const { invoke, calls } = fakeInvoke({ chat_send: { messages: [learner, agent], notice: null } })
    const view = await sendChat(invoke, "course-1", "What is a median?")
    expect(calls).toEqual([{ command: "chat_send", args: { courseId: "course-1", text: "What is a median?" } }])
    expect(view).toEqual({ messages: [learner, agent], notice: null })
  })
  test("the general conversation sends a null course id", async () => {
    const { invoke, calls } = fakeInvoke({ chat_send: { messages: [learner], notice: "Run failed." } })
    const view = await sendChat(invoke, null, "hi")
    expect(calls[0]?.args).toEqual({ courseId: null, text: "hi" })
    expect(view.notice).toBe("Run failed.")
  })
  test("loading asks chat_view for the chosen conversation and drops malformed rows", async () => {
    const { invoke, calls } = fakeInvoke({ chat_view: { messages: [learner, { id: "x" }], notice: null } })
    const view = await loadChat(invoke, "course-2")
    expect(calls).toEqual([{ command: "chat_view", args: { courseId: "course-2" } }])
    expect(view.messages).toEqual([learner])
  })
  test("courses come from list_courses as id and title", async () => {
    const { invoke } = fakeInvoke({ list_courses: [{ id: "c1", title: "STA111", extra: 1 }, { nope: true }] })
    expect(await loadCourses(invoke)).toEqual([{ id: "c1", title: "STA111" }])
  })
})
