import { describe, expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import { renderToStaticMarkup } from "react-dom/server"
import {
  AgentChat,
  ApprovalCard,
  StudentStep,
  TaskTool,
  neutralTheme,
  tutorioTheme,
  type CustomToolRendererProps,
  type UIMessage,
} from "../index"
import { RawTrace, traceMessages } from "./trace"

const noop = () => undefined

function chat(parts: UIMessage["parts"], extra: Partial<Parameters<typeof AgentChat>[0]> = {}, mode: "light" | "dark" = "light") {
  const messages: UIMessage[] = [{ id: "m1", role: "assistant", parts }]
  return renderToStaticMarkup(
    <AgentChat messages={messages} onSend={noop} status="ready" onStop={noop} theme={tutorioTheme} colorMode={mode} {...extra} />,
  )
}

describe("1. root is a flex column without consumer CSS", () => {
  test("root carries its own flex-column style", () => {
    const html = chat([{ type: "text", text: "hi" }])
    const root = /<div[^>]*class="an-root[^"]*"[^>]*>/.exec(html)?.[0] ?? ""
    expect(root).toContain("display:flex")
    expect(root).toContain("flex-direction:column")
  })
  test("shipped stylesheet also makes .an-root a flex column", () => {
    const css = readFileSync(new URL("../../styles/agent-ui.css", import.meta.url), "utf8")
    expect(css).toMatch(/\.an-root\s*\{[^}]*display:\s*flex[^}]*flex-direction:\s*column/)
  })
})

describe("2. failed tools show text, icon and colour", () => {
  for (const mode of ["light", "dark"] as const) {
    test(`output-error (${mode})`, () => {
      const html = chat([{ type: "tool-Read", toolCallId: "t1", state: "output-error", input: { file_path: "a.txt" }, errorText: "no such file" }], {}, mode)
      expect(html).toContain('data-an-state="error"')
      expect(html).toContain("Failed")
      expect(html).toContain("<svg")
    })
    test(`Bash exit code 2 (${mode})`, () => {
      const html = chat([{ type: "tool-Bash", toolCallId: "t2", state: "output-available", input: { command: "false" }, output: { stdout: "", stderr: "boom", exitCode: 2 } }], {}, mode)
      expect(html).toContain('data-an-state="error"')
      expect(html).toContain("exit 2")
    })
  }
  test("Bash exit 0 is not an error", () => {
    const html = chat([{ type: "tool-Bash", toolCallId: "t3", state: "output-available", input: { command: "true" }, output: { stdout: "ok", exitCode: 0 } }])
    expect(html).not.toContain('data-an-state="error"')
  })
  test("Bash output-error is not left spinning", () => {
    const html = chat([{ type: "tool-Bash", toolCallId: "t4", state: "output-error", input: { command: "x" }, errorText: "denied" }])
    expect(html).toContain('data-an-state="error"')
  })
  test("MCP tool output-error", () => {
    const html = chat([{ type: "tool-mcp__tutorio__recompute", toolCallId: "t5", state: "output-error", input: {}, errorText: "x" }])
    expect(html).toContain('data-an-state="error"')
    expect(html).toContain("Failed")
  })
})

describe("3. nested sub-agent rows have readable names", () => {
  const task = { type: "tool-Task", toolCallId: "task1", state: "output-available", input: { description: "check" }, output: {} }
  const render = (nested: Record<string, unknown>[], toolNames?: Record<string, string>) => {
    const messages: UIMessage[] = [{ id: "m", role: "assistant", parts: [task, ...nested] as UIMessage["parts"] }]
    return renderToStaticMarkup(
      <AgentChat messages={messages} onSend={noop} status="ready" onStop={noop} theme={tutorioTheme} {...(toolNames ? { toolNames } : {})} />,
    )
  }
  const nestedPart = (extra: Record<string, unknown>) => ({ type: "tool-mcp__tutorio__recompute_answers", toolCallId: "task1:n1", state: "output-available", ...extra })
  const expanded = (part: Record<string, unknown>, toolNames?: Record<string, string>) =>
    renderToStaticMarkup(
      <AgentChat messages={[{ id: "m", role: "assistant", parts: [task, part] as UIMessage["parts"] }]} onSend={noop} status="ready" onStop={noop} theme={tutorioTheme} {...(toolNames ? { toolNames } : {})} />,
    )
  test("title from input", () => {
    const html = renderToStaticMarkup(
      <TaskTool part={task} nestedTools={[nestedPart({ input: { title: "Recompute every answer" } })]} defaultExpanded />,
    )
    expect(html).toContain("Recompute every answer")
    expect(html).not.toContain("mcp__")
  })
  test("name map by tool name", () => {
    const html = renderToStaticMarkup(
      <TaskTool part={task} nestedTools={[nestedPart({ input: {} })]} toolNames={{ recompute_answers: "Recomputing maths" }} defaultExpanded />,
    )
    expect(html).toContain("Recomputing maths")
    expect(html).not.toContain("mcp__")
  })
  test("fallback is humanised, never raw", () => {
    const html = renderToStaticMarkup(<TaskTool part={task} nestedTools={[nestedPart({ input: {} })]} defaultExpanded />)
    expect(html).toContain("Recompute answers")
    expect(html).not.toContain("mcp__")
  })
  test("nested failure is flagged", () => {
    const html = renderToStaticMarkup(<TaskTool part={task} nestedTools={[nestedPart({ state: "output-error", input: {} })]} defaultExpanded />)
    expect(html).toContain('data-an-state="error"')
  })
  test("full chat renders without throwing", () => {
    expect(render([nestedPart({ input: {} })])).toContain("Completed Subagent")
    expect(expanded(nestedPart({ input: {} }))).toContain("an-tool-task")
  })
})

describe("4. custom renderers work for any server name", () => {
  const Custom = ({ name, status }: CustomToolRendererProps) => <b>custom:{name}:{status}</b>
  for (const server of ["user-tools", "tutorio", "some-other_server"]) {
    test(`server ${server}`, () => {
      const html = chat([{ type: `tool-mcp__${server}__recompute`, toolCallId: "c1", state: "output-available", input: {}, output: { ok: 1 } }], { toolRenderers: { recompute: Custom } })
      expect(html).toContain("custom:recompute:success")
    })
  }
  test("server-qualified key wins over bare key", () => {
    const Specific = () => <b>specific</b>
    const html = chat([{ type: "tool-mcp__tutorio__recompute", toolCallId: "c2", state: "output-available", input: {}, output: {} }], { toolRenderers: { recompute: Custom, tutorio__recompute: Specific } })
    expect(html).toContain("specific")
  })
  test("custom renderer reports error status", () => {
    const html = chat([{ type: "tool-mcp__tutorio__recompute", toolCallId: "c3", state: "output-error", input: {} }], { toolRenderers: { recompute: Custom } })
    expect(html).toContain("custom:recompute:error")
  })
})

describe("5. ApprovalCard and StudentStep", () => {
  test("ApprovalCard renders title, body and actions", () => {
    const html = renderToStaticMarkup(
      <ApprovalCard title="Publish question 4?" body="It replaces version 2." primary={{ label: "Publish", onClick: noop }} secondary={{ label: "Review diff", onClick: noop }} />,
    )
    expect(html).toContain("Publish question 4?")
    expect(html).toContain("It replaces version 2.")
    expect(html).toContain("Publish</button>")
    expect(html).toContain("Review diff</button>")
    const css = readFileSync(new URL("../../styles/agent-ui.css", import.meta.url), "utf8")
    expect(/\.an-approval-card\s*\{[^}]*var\(--an-/.test(css)).toBe(true)
  })
  test("ApprovalCard disabled state disables both actions", () => {
    const html = renderToStaticMarkup(
      <ApprovalCard title="t" primary={{ label: "Go", onClick: noop }} secondary={{ label: "No", onClick: noop }} disabled />,
    )
    expect(html.match(/disabled=""/g)?.length).toBe(2)
    expect(html).toContain('aria-disabled="true"')
  })
  test("ApprovalCard secondary is optional", () => {
    const html = renderToStaticMarkup(<ApprovalCard title="t" primary={{ label: "Go", onClick: noop }} />)
    expect(html.match(/<button/g)?.length).toBe(1)
  })
  const icon = <svg data-testid="ic" />
  test("StudentStep statuses", () => {
    const done = renderToStaticMarkup(<StudentStep icon={icon} title="Recomputed" detail="9 of 9" status="success" />)
    expect(done).toContain("Recomputed")
    expect(done).toContain("9 of 9")
    expect(done).toContain("Done")
    expect(done).toContain('data-testid="ic"')
    const pending = renderToStaticMarkup(<StudentStep icon={icon} title="t" detail="d" status="pending" />)
    expect(pending).toContain("Working")
    expect(pending).not.toContain('data-testid="ic"')
    const failed = renderToStaticMarkup(<StudentStep icon={icon} title="t" detail="d" status="error" />)
    expect(failed).toContain("Failed")
    expect(failed).toContain('data-an-state="error"')
  })
})

describe("theme", () => {
  test("light and dark define the same keys", () => {
    expect(Object.keys(tutorioTheme.dark).sort()).toEqual(Object.keys(tutorioTheme.light).sort())
  })
  test("the neutral theme covers the same keys and is grey outside errors and diffs", () => {
    for (const mode of ["light", "dark"] as const) {
      expect(Object.keys(neutralTheme[mode]).sort()).toEqual(Object.keys(tutorioTheme[mode]).sort())
      for (const [key, value] of Object.entries(neutralTheme[mode])) {
        if (/error|diff/.test(key)) continue
        expect(`${key} ${value}`).toMatch(/#([0-9a-f]{2})\1\1$/)
      }
    }
  })
})

describe("lookups ignore Object.prototype", () => {
  test("a tool named constructor does not resolve to a prototype member", () => {
    const html = chat([{ type: "tool-mcp__tutorio__constructor", toolCallId: "p1", state: "output-available", input: {}, output: {} }], { toolRenderers: {} })
    expect(html).not.toContain("custom")
  })
})

describe("raw trace (admin review)", () => {
  const rows = [
    { seq: 1, runId: "r1", parentId: null, kind: "stage", stage: "notes", state: "running" as const, counts: { done: 0, total: 3 }, startedAt: "2026-01-01T00:00:00.000Z", finishedAt: null },
    { seq: 2, runId: "r2", parentId: "r1", kind: "stage", stage: "notes_section", state: "failed" as const, counts: { done: 0, total: 3 }, startedAt: "2026-01-01T00:00:01.000Z", finishedAt: "2026-01-01T00:00:02.000Z" },
  ]
  test("one tool row per event, with its state, and no input bar", () => {
    const html = renderToStaticMarkup(<RawTrace rows={rows} />)
    expect(traceMessages(rows)[0]?.parts).toHaveLength(2)
    expect(html).toContain("notes_section")
    expect(html).toContain('data-an-state="error"')
    expect(html).not.toContain("<textarea")
  })
})
