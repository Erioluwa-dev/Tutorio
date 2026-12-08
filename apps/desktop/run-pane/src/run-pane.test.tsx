import { describe, expect, test } from "bun:test"
import { renderToStaticMarkup } from "react-dom/server"
import { isValidElement, type ReactElement, type ReactNode } from "react"
import { ApprovalCard } from "@tutorio/agent-ui/tutorio"
import { applyEvent, blindSolveMatches, buildMessages, traceStatus, type WireEvent } from "./events"
import { ApprovalList, PublishGate, SteerBar, TraceView, submitSteer } from "./run-pane"
import { resolveApproval, type Invoke } from "./host"
import { APPROVALS_CHANGED, createActivity, createResolver, watchApprovals } from "./approvals"

/** A disabled button, not the card's aria-disabled="false". */
const DISABLED_BUTTON = /<button[^>]*\sdisabled/
const T0 = "2026-01-01T00:00:00.000Z"
function ev(over: Partial<WireEvent> & { runId: string }): WireEvent {
  return { parentId: null, kind: "step", stage: "step", state: "succeeded", counts: { done: 1, total: 1 }, startedAt: T0, finishedAt: T0, ...over }
}

const lead = ev({ runId: "run1:lead", parentId: "run1", stage: "lead:claude" })
const leadTool = ev({ runId: "t1", parentId: "run1:lead", kind: "tool", stage: "tool_call", toolName: "mcp__tutorio__replace_questions", args: { count: 3 } })
const checker = ev({ runId: "run1:checker", parentId: "run1:lead", stage: "checker:codex", counts: { done: 3, total: 3, passed: 3, failed: 0 } })
const checkerTool = ev({ runId: "t2", parentId: "run1:checker", kind: "tool", stage: "tool_call", toolName: "mcp__tutorio__recompute_answers", args: { question: 2 } })
const root = ev({ runId: "run1", stage: "generate_notes", state: "running", finishedAt: null })

describe("trace from fake run events", () => {
  const events = [root, lead, leadTool, checker, checkerTool]
  test("renders the run as a sub-agent row", () => {
    expect(renderToStaticMarkup(<TraceView events={events} />)).toContain("generate_notes")
  })
  test("carries tool names, arguments and the nested checker into the chat parts", () => {
    const parts = buildMessages(events)[0]?.parts as { type: string; input: Record<string, unknown> }[]
    expect(parts.map((p) => p.type)).toEqual(["tool-Task", "tool-lead:claude", "tool-mcp__tutorio__replace_questions", "tool-checker:codex", "tool-mcp__tutorio__recompute_answers"])
    expect(parts[2]?.input).toMatchObject({ count: 3 })
    expect(parts[4]?.input).toMatchObject({ question: 2 })
  })
  test("nests every descendant under its top-level run with the parent:child id the chat expects", () => {
    const ids = buildMessages(events)[0]?.parts.map((p) => (p as { toolCallId: string }).toolCallId)
    expect(ids).toEqual(["run1", "run1:run1_lead", "run1:t1", "run1:run1_checker", "run1:t2"])
  })
  test("a paused step is shown as waiting, not failed", () => {
    const html = renderToStaticMarkup(<TraceView events={[ev({ runId: "p", state: "paused", finishedAt: null, stage: "write_questions" })]} />)
    expect(html).not.toContain('data-an-state="error"')
    expect(html).toContain("write_questions (paused)")
  })
  test("a failed step is flagged", () => {
    const html = renderToStaticMarkup(<TraceView events={[ev({ runId: "f", state: "failed", stage: "x" })]} />)
    expect(html).toContain('data-an-state="error"')
  })
  describe("the Task row follows its event", () => {
    const withChild = (state: WireEvent["state"]) => [
      ev({ runId: "r", stage: "generate_notes", state, finishedAt: state === "running" || state === "paused" ? null : T0 }),
      ev({ runId: "r:c", parentId: "r", stage: "lead:claude", state: "succeeded" }),
    ]
    test("running reads as running, not completed", () => {
      const html = renderToStaticMarkup(<TraceView events={withChild("running")} />)
      expect(html).toContain("Running Subagent")
      expect(html).not.toContain("Completed Subagent")
    })
    test("succeeded reads as completed", () => {
      const html = renderToStaticMarkup(<TraceView events={withChild("succeeded")} />)
      expect(html).toContain("Completed Subagent")
      expect(html).not.toContain("Running Subagent")
    })
    test("failed reads as failed, not completed", () => {
      const html = renderToStaticMarkup(<TraceView events={withChild("failed")} />)
      expect(html).not.toContain("Completed Subagent")
      expect(html).toContain('data-an-state="error"')
    })
    test("paused reads as paused, not running or completed", () => {
      const html = renderToStaticMarkup(<TraceView events={withChild("paused")} />)
      expect(html).toContain("Paused Subagent")
      expect(html).not.toContain("Completed Subagent")
      expect(html).not.toContain("Running Subagent")
    })
    test("the chat streams while any event is unfinished and rests once all have ended", () => {
      expect(traceStatus(withChild("running"))).toBe("streaming")
      expect(traceStatus(withChild("paused"))).toBe("streaming")
      expect(traceStatus(withChild("succeeded"))).toBe("ready")
      expect(traceStatus(withChild("failed"))).toBe("ready")
    })
  })
  test("every step row shows its state in words", () => {
    const html = renderToStaticMarkup(
      <TraceView events={[root, lead, ev({ runId: "t9", parentId: "run1", kind: "tool", toolName: "mcp__tutorio__submit_answer", state: "paused", finishedAt: null }), ev({ runId: "t8", parentId: "run1", kind: "tool", toolName: "mcp__tutorio__recompute_answers", state: "running", finishedAt: null }), ev({ runId: "t7", parentId: "run1", kind: "tool", toolName: "mcp__tutorio__replace_questions", state: "failed" })]} />,
    )
    for (const word of ["Done", "Running", "Paused", "Failed"]) expect(html).toContain(word)
  })
  test("a later event for the same run replaces the earlier one", () => {
    const next = applyEvent([root], { ...root, state: "succeeded" })
    expect(next).toHaveLength(1)
    expect(next[0]?.state).toBe("succeeded")
  })
})

describe("approval card", () => {
  const approvals = [{ id: "req-1", agent: "External ACP session", action: "read_protected_file", reason: "Needs notes.txt" }]
  function findCards(node: ReactNode, out: ReactElement<{ primary: { onClick: () => void }; secondary?: { onClick: () => void } }>[] = []) {
    if (Array.isArray(node)) node.forEach((n: ReactNode) => findCards(n, out))
    else if (isValidElement<{ children?: ReactNode }>(node)) {
      if (node.type === ApprovalCard) out.push(node as never)
      findCards(node.props.children, out)
    }
    return out
  }
  test("Approve and Deny resolve through council_action with the request id", async () => {
    const calls: { command: string; args: unknown }[] = []
    const invoke: Invoke = (command, args) => {
      calls.push({ command, args })
      return Promise.resolve({})
    }
    const tree = ApprovalList({ approvals, onResolve: (id, approve) => resolveApproval(invoke, id, approve) })
    const [card] = findCards(tree)
    card?.props.primary.onClick()
    card?.props.secondary?.onClick()
    await Promise.resolve()
    expect(calls).toEqual([
      { command: "council_action", args: { action: { type: "resolve", requestId: "req-1", approve: true } } },
      { command: "council_action", args: { action: { type: "resolve", requestId: "req-1", approve: false } } },
    ])
  })
  test("shows the action and reason", () => {
    const html = renderToStaticMarkup(<ApprovalList approvals={approvals} onResolve={() => Promise.resolve()} />)
    expect(html).toContain("read_protected_file")
    expect(html).toContain("Needs notes.txt")
  })
})

describe("publish gate", () => {
  test("blind solve matches only when a finished checker passed every question", () => {
    expect(blindSolveMatches([lead, checker])).toBe(true)
    expect(blindSolveMatches([lead])).toBe(false)
    expect(blindSolveMatches([lead, { ...checker, counts: { done: 3, total: 3, passed: 2, failed: 1 } }])).toBe(false)
    expect(blindSolveMatches([lead, { ...checker, state: "running", finishedAt: null }])).toBe(false)
    expect(blindSolveMatches([lead, { ...checker, counts: { done: 1, total: 1 } }])).toBe(false)
  })
  test("publish is disabled with a reason until the blind solve matches, then enabled", () => {
    const before = renderToStaticMarkup(<PublishGate matched={false} onPublish={() => undefined} />)
    expect(before).toMatch(DISABLED_BUTTON)
    expect(before).toContain("blind")
    const after = renderToStaticMarkup(<PublishGate matched onPublish={() => undefined} />)
    expect(after).not.toMatch(DISABLED_BUTTON)
  })
  test("publish stays disabled when the host offers no publish command", () => {
    expect(renderToStaticMarkup(<PublishGate matched onPublish={null} />)).toMatch(DISABLED_BUTTON)
  })
})

describe("input bar", () => {
  test("is disabled and shows the reason when the CLI takes no follow-up input", () => {
    const html = renderToStaticMarkup(<SteerBar steer={{ supported: false, reason: "Claude Code runs one prompt per run." }} />)
    expect(html).toMatch(/<input[^>]*\sdisabled/)
    expect(html).toMatch(DISABLED_BUTTON)
    expect(html).toContain("Claude Code runs one prompt per run.")
  })
  test("is enabled when steering is supported, and sends trimmed text", async () => {
    const sent: string[] = []
    const steer = { supported: true as const, send: (text: string) => { sent.push(text); return Promise.resolve() } }
    expect(renderToStaticMarkup(<SteerBar steer={steer} />)).not.toMatch(/\sdisabled/)
    await submitSteer("  focus on q3  ", steer)
    await submitSteer("   ", steer)
    expect(sent).toEqual(["focus on q3"])
  })
  test("submitSteer does nothing when unsupported", async () => {
    await submitSteer("hi", { supported: false, reason: "no" })
  })
})

describe("single approval owner", () => {
  const items = [{ id: "req-1", agent: "External ACP session", action: "read_protected_file", reason: "Needs notes.txt" }]
  const flush = async () => { for (let i = 0; i < 5; i++) await Promise.resolve() }
  /** Records intervals instead of scheduling them. */
  function fakeTimers() {
    const handlers: (() => void)[] = []
    return { handlers, timers: { setInterval: (h: () => void) => handlers.push(h), clearInterval: () => { handlers.length = 0 } } }
  }

  test("an inactive pane does not poll, on a timer or on the refresh signal", async () => {
    const calls: string[] = []
    const invoke: Invoke = (command) => { calls.push(command); return Promise.resolve([]) }
    const target = new EventTarget()
    const { handlers, timers } = fakeTimers()
    const stop = watchApprovals({ active: false, invoke, onItems: () => undefined, onError: () => undefined, target, timers })
    target.dispatchEvent(new CustomEvent(APPROVALS_CHANGED))
    await flush()
    stop()
    expect(calls).toEqual([])
    expect(handlers).toHaveLength(0)
  })

  test("an active pane polls at once, on each tick and on the refresh signal, then stops", async () => {
    const calls: string[] = []
    const invoke: Invoke = (command) => { calls.push(command); return Promise.resolve(items) }
    const target = new EventTarget()
    const { handlers, timers } = fakeTimers()
    const seen: number[] = []
    const stop = watchApprovals({ active: true, invoke, onItems: (list) => seen.push(list.length), onError: () => undefined, target, timers })
    await flush()
    expect(calls).toEqual(["council_pending"])
    handlers[0]?.()
    target.dispatchEvent(new CustomEvent(APPROVALS_CHANGED))
    await flush()
    expect(calls).toHaveLength(3)
    stop()
    target.dispatchEvent(new CustomEvent(APPROVALS_CHANGED))
    await flush()
    expect(calls).toHaveLength(3)
  })

  test("a read that started before a newer one cannot overwrite it", async () => {
    const resolvers: ((value: unknown) => void)[] = []
    const invoke: Invoke = () => new Promise((resolve) => { resolvers.push(resolve) })
    const target = new EventTarget()
    const seen: number[] = []
    watchApprovals({ active: true, invoke, onItems: (list) => seen.push(list.length), onError: () => undefined, target, timers: fakeTimers().timers })
    target.dispatchEvent(new CustomEvent(APPROVALS_CHANGED))
    resolvers[1]?.([])
    resolvers[0]?.(items)
    await flush()
    expect(seen).toEqual([0])
  })

  test("resolving from the pane dispatches the refresh signal", async () => {
    const target = new EventTarget()
    let signals = 0
    target.addEventListener(APPROVALS_CHANGED, () => { signals++ })
    const resolved: string[] = []
    const resolve = createResolver({ invoke: () => Promise.resolve({}), target, onBusy: () => undefined, onResolved: (id) => resolved.push(id), onError: () => undefined })
    await resolve("req-1", true)
    expect(resolved).toEqual(["req-1"])
    expect(signals).toBe(1)
  })

  test("a failed resolve reports the error, sends no signal and frees the buttons", async () => {
    const target = new EventTarget()
    let signals = 0
    target.addEventListener(APPROVALS_CHANGED, () => { signals++ })
    const errors: string[] = []
    const busy: string[][] = []
    const resolve = createResolver({
      invoke: () => Promise.reject(new Error("already resolved")),
      target,
      onBusy: (ids) => busy.push([...ids]),
      onResolved: () => undefined,
      onError: (message) => errors.push(message),
    })
    await resolve("req-1", false)
    expect(errors).toEqual(["Couldn’t record the decision: already resolved"])
    expect(signals).toBe(0)
    expect(busy).toEqual([["req-1"], []])
  })

  test("a second press while the first is in flight is ignored and the card is disabled", async () => {
    let release: (value: unknown) => void = () => undefined
    let invokes = 0
    const invoke: Invoke = () => { invokes++; return new Promise((resolve) => { release = resolve }) }
    const busy: string[][] = []
    const resolve = createResolver({ invoke, target: new EventTarget(), onBusy: (ids) => busy.push([...ids]), onResolved: () => undefined, onError: () => undefined })
    const first = resolve("req-1", true)
    await resolve("req-1", false)
    expect(invokes).toBe(1)
    expect(busy[0]).toEqual(["req-1"])
    release({})
    await first
    expect(busy.at(-1)).toEqual([])
    const inFlight = renderToStaticMarkup(<ApprovalList approvals={items} onResolve={() => Promise.resolve()} busy={new Set(["req-1"])} />)
    expect(inFlight.match(/<button[^>]*\sdisabled/g)).toHaveLength(2)
    const idle = renderToStaticMarkup(<ApprovalList approvals={items} onResolve={() => Promise.resolve()} />)
    expect(idle).not.toMatch(DISABLED_BUTTON)
  })

  test("activity notifies only on a change", () => {
    const activity = createActivity()
    let notified = 0
    activity.subscribe(() => { notified++ })
    activity.set(false)
    activity.set(true)
    activity.set(true)
    expect(notified).toBe(1)
    expect(activity.get()).toBe(true)
  })
})
