import { describe, expect, test } from "bun:test"
import { renderToStaticMarkup } from "react-dom/server"
import { ChatCrashed, ChatErrorBoundary, crashDetail } from "./error-boundary"
import { logUiEvent, type Invoke } from "./host"

// React's server renderer does not run error boundaries, so the throw-and-recover path is checked in a browser by
// preview/journey.mjs ("boundary"). These cover the pieces it is built from.
describe("chat error boundary", () => {
  test("the fallback says what happened and offers Reload chat", () => {
    const html = renderToStaticMarkup(<ChatCrashed message="Invalid regular expression" onReload={() => undefined} />)
    expect(html).toContain("Chat hit an error")
    expect(html).toContain("Invalid regular expression")
    expect(html).toContain("Reload chat")
    expect(html).toContain('role="alert"')
  })
  test("any thrown value becomes the error state, even a non-Error", () => {
    expect(ChatErrorBoundary.getDerivedStateFromError(new TypeError("x"))).toEqual({ error: new TypeError("x") })
    expect(ChatErrorBoundary.getDerivedStateFromError("boom")).toEqual({ error: "boom" })
    expect(ChatErrorBoundary.getDerivedStateFromError(null).error).toBeInstanceOf(Error)
  })
  test("the logged detail names the error and the top of the component stack", () => {
    const stack = "\n    at CardPart (chat-pane.js:1:1)\n    at ToolRenderer (chat-pane.js:2:2)\n    at MessageList (x)\n    at AgentChat (y)"
    expect(crashDetail(new TypeError("card.payload is undefined"), { componentStack: stack })).toBe(
      "card.payload is undefined (in at CardPart (chat-pane.js:1:1) < at ToolRenderer (chat-pane.js:2:2) < at MessageList (x))",
    )
    expect(crashDetail("boom", { componentStack: "" })).toBe("boom")
  })
  test("logging goes to log_ui_event and a failed log never rejects", async () => {
    const calls: unknown[] = []
    const failing: Invoke = (command, args) => { calls.push({ command, args }); return Promise.reject(new Error("no backend")) }
    const errors: unknown[] = []
    const original = console.error
    console.error = (...args: unknown[]) => { errors.push(args) }
    try {
      logUiEvent(failing, "chat_pane_error", "boom")
      await new Promise((resolve) => setTimeout(resolve, 0))
    } finally {
      console.error = original
    }
    expect(calls).toEqual([{ command: "log_ui_event", args: { kind: "chat_pane_error", detail: "boom" } }])
    expect(errors).toHaveLength(1)
  })
})
