import { describe, expect, test } from "bun:test"
import { renderToStaticMarkup } from "react-dom/server"
import { ChatColumn, courseSuggestions, homeSuggestions, returnedDraft, stepsSummary, toUIMessages, type ColumnState } from "./chat-pane"
import { STEPS_EVENT, followSteps, loadChat, loadCourses, sendChat, type ChatMessage, type ChatStep, type Invoke, type Listen } from "./host"
import { createShell } from "./shell"

const T = "2026-12-09T10:00:00Z"
const learner: ChatMessage = { id: 1, role: "learner", text: "What is a median?", created: T, card: null, steps: [] }
const agent: ChatMessage = { id: 2, role: "agent", text: "The middle value once the data is sorted.", created: T, card: null, steps: [] }

const base: ColumnState = { loading: false, messages: [], pending: null, live: [], notice: null, error: null }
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
  test("pending: the sent text shows, Send is replaced and the wait is announced; the learner can type ahead", () => {
    const html = render({ messages: [learner, agent], pending: "And the mode?" })
    expect(html).toContain("And the mode?")
    expect(html).toContain("Your study agent is replying")
    expect(html).not.toMatch(/<textarea[^>]*disabled/)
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
  test("a mock exam replaces the thread and the message box", () => {
    const html = renderToStaticMarkup(<ChatColumn state={{ ...base, messages: [learner, agent] }} scopeLabel="STA111" draft="" onDraft={noop} onSend={noop} takeover={<p>Question 1</p>} />)
    expect(html).toContain("Question 1")
    expect(html).not.toContain("<textarea")
    expect(html).not.toContain("What is a median?")
  })
  test("a conversation that is not showing stays rendered but hidden", () => {
    const html = renderToStaticMarkup(<ChatColumn state={{ ...base, messages: [learner] }} scopeLabel="STA111" draft="half typed" onDraft={noop} onSend={noop} hidden />)
    expect(html).toMatch(/^<div class="chat-pane" hidden=""/)
    expect(html).toContain("half typed")
  })
})

describe("ways to start", () => {
  const courses = ["a", "b", "c", "d"].map((id) => ({ id, title: `Course ${id}` }))
  test("the general conversation opens courses, at most three, or offers to add the first", () => {
    const opened: string[] = []
    const items = homeSuggestions(courses, (id) => { opened.push(id) }, noop)
    expect(items.map((i) => i.label)).toEqual(["Course a", "Course b", "Course c"])
    items[1]?.onPick()
    expect(opened).toEqual(["b"])
    let created = 0
    homeSuggestions([], noop, () => { created += 1 })[0]?.onPick()
    expect(created).toBe(1)
  })
  test("a course conversation sends exactly what the row says, and offers setup only without an exam date", () => {
    const asked: string[] = []
    const items = courseSuggestions(null, (text) => { asked.push(text) })
    for (const item of items) item.onPick()
    expect(asked).toEqual(items.map((i) => i.label))
    expect(asked[0]).toBe("Help me set up my exam")
    const ready = courseSuggestions({ title: "STA111", examDate: "2027-01-14", targetPercent: 70, targetGrade: "A", preparedness: 3, hoursPerWeek: 9 }, noop)
    expect(ready.map((i) => i.label)).not.toContain("Help me set up my exam")
  })
  test("they show only while the conversation is empty", () => {
    const suggestions = homeSuggestions(courses, noop, noop)
    const column = (messages: ChatMessage[]) => renderToStaticMarkup(<ChatColumn state={{ ...base, messages }} scopeLabel="General" general draft="" onDraft={noop} onSend={noop} suggestions={suggestions} />)
    expect(column([])).toContain("Course a")
    expect(column([])).toContain("What are we studying today?")
    expect(column([learner])).not.toContain("Course a")
  })
})

describe("text handed back after a failed or stopped send", () => {
  test("goes back as it was, ahead of anything typed meanwhile", () => {
    expect(returnedDraft("Explain skewness", "")).toBe("Explain skewness")
    expect(returnedDraft("Explain skewness", "and kurtosis")).toBe("Explain skewness\n\nand kurtosis")
  })
})

describe("the shell's requests", () => {
  test("each one names a conversation and counts as a new showing; none means the general one", () => {
    const shell = createShell()
    let told = 0
    const stop = shell.subscribe(() => { told += 1 })
    shell.show({ courseId: "c1" })
    expect(shell.get()).toMatchObject({ courseId: "c1", shown: 1 })
    shell.show({})
    expect(shell.get()).toMatchObject({ courseId: null, shown: 2 })
    stop()
    shell.show({ courseId: "c2" })
    expect(told).toBe(2)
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

const steps: ChatStep[] = [
  { title: "Read your course", detail: "STA111", state: "done" },
  { title: "Used a Tutorio tool", detail: "", state: "failed" },
  { title: "Checked your goal", detail: "Exam date, target and study hours", state: "running" },
]
const [firstStep, secondStep] = steps as [ChatStep, ChatStep, ChatStep]
const agentWithSteps: ChatMessage = { ...agent, steps }

describe("step rows (K-003)", () => {
  test("stored steps render above the agent's reply, in call order", () => {
    const html = render({ messages: [learner, agentWithSteps] })
    const at = (text: string) => html.indexOf(text)
    expect(at("Read your course")).toBeGreaterThan(at("What is a median?"))
    expect(at("Used a Tutorio tool")).toBeGreaterThan(at("Read your course"))
    expect(at("Checked your goal")).toBeGreaterThan(at("Used a Tutorio tool"))
    expect(at("The middle value once the data is sorted.")).toBeGreaterThan(at("Checked your goal"))
  })
  test("running, done and failed each say their state in words", () => {
    const html = render({ messages: [learner, agentWithSteps] })
    expect(html).toContain("Working")
    expect(html).toContain("Done")
    expect(html).toContain("Failed")
    expect(html).toContain('data-state="failed"')
  })
  test("messages without steps draw no step rows", () => {
    expect(render({ messages: [learner, agent] })).not.toContain("chat-steps")
  })
  test("live steps show under the pending message while the run works", () => {
    const html = render({ messages: [learner, agent], pending: "And the mode?", live: [firstStep] })
    expect(html.indexOf("Read your course")).toBeGreaterThan(html.indexOf("And the mode?"))
  })
  test("finished steps fold into one line that names them, repeats once and any failure", () => {
    expect(stepsSummary([firstStep])).toBe("Read your course")
    expect(stepsSummary(steps)).toBe("Read your course, used a Tutorio tool and checked your goal (1 failed)")
    expect(stepsSummary([firstStep, firstStep])).toBe("Read your course")
    const many = ["One", "Two", "Three", "Four", "Five"].map((title): ChatStep => ({ title, detail: "", state: "done" }))
    expect(stepsSummary(many)).toBe("One, two, three and 2 more")
    expect(render({ messages: [learner, agentWithSteps] })).toContain("<details")
    expect(render({ messages: [learner], pending: "More?", live: [firstStep] })).not.toContain("<details")
  })
  test("no tool names reach the markup", () => {
    const html = render({ messages: [learner, agentWithSteps], pending: "More?", live: steps })
    expect(html).not.toContain("read_course")
    expect(html).not.toContain("mcp__")
  })
})

describe("live step events", () => {
  /** Stands in for window.__TAURI__.event.listen: keeps the handler and counts unlistens. */
  function fakeListen() {
    const box: { handler: ((event: { payload: unknown }) => void) | null; event: string; unlistened: number } = { handler: null, event: "", unlistened: 0 }
    const listen: Listen = (event, handler) => {
      box.event = event
      box.handler = handler
      return Promise.resolve(() => { box.unlistened += 1 })
    }
    const emit = (payload: unknown) => { box.handler?.({ payload }) }
    return { listen, box, emit }
  }
  const tick = () => new Promise((done) => setTimeout(done, 0))

  test("an event for the current course updates the pending rows", async () => {
    const { listen, box, emit } = fakeListen()
    const seen: ChatStep[][] = []
    followSteps(listen, "c1", (s) => { seen.push(s) })
    await tick()
    expect(box.event).toBe(STEPS_EVENT)
    emit({ courseId: "c1", steps })
    expect(seen).toEqual([steps])
  })
  test("the general conversation follows events with a null course id only", async () => {
    const { listen, emit } = fakeListen()
    const seen: ChatStep[][] = []
    followSteps(listen, null, (s) => { seen.push(s) })
    await tick()
    emit({ courseId: "c1", steps })
    emit({ courseId: null, steps: [firstStep] })
    expect(seen).toEqual([[firstStep]])
  })
  test("an event for another course is ignored, and malformed steps are dropped", async () => {
    const { listen, emit } = fakeListen()
    const seen: ChatStep[][] = []
    followSteps(listen, "c1", (s) => { seen.push(s) })
    await tick()
    emit({ courseId: "c2", steps })
    emit({ courseId: "c1", steps: [{ title: "x" }, secondStep] })
    expect(seen).toEqual([[secondStep]])
  })
  test("the listener is removed on unmount, even if it was still being added", async () => {
    const { listen, box } = fakeListen()
    const stopEarly = followSteps(listen, "c1", noop)
    stopEarly()
    await tick()
    expect(box.unlistened).toBe(1)
    const stopLater = followSteps(listen, "c1", noop)
    await tick()
    stopLater()
    expect(box.unlistened).toBe(2)
  })
  test("steps load from chat_view with each message; missing steps read empty", async () => {
    const { invoke } = fakeInvoke({ chat_view: { messages: [{ ...learner, steps: undefined }, { ...agent, steps: [...steps, { title: 1 }] }], notice: null } })
    const view = await loadChat(invoke, "c1")
    expect(view.messages[1]?.steps).toEqual(steps)
    expect(view.messages[0]?.steps).toEqual([])
  })
})
