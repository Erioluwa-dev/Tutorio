import { AgentChat } from "../an-agent-chat"
import type { UIMessage } from "../types/ui-message"
import { tutorioTheme } from "./theme"

/** One stored job event as the admin trace reads it (D-39): codes, state and counts only, never content. */
export interface TraceRow {
  seq: number
  runId: string
  parentId: string | null
  kind: string
  stage: string
  state: "pending" | "running" | "succeeded" | "failed" | "paused"
  counts: { done: number; total: number; passed?: number | undefined; failed?: number | undefined }
  startedAt: string
  finishedAt: string | null
}

const noop = (): void => undefined

/** A read-only trace has nothing to send. */
const NoInput = (): null => null

const TOOL_STATE = {
  pending: "input-streaming",
  running: "input-available",
  paused: "input-available",
  succeeded: "output-available",
  failed: "output-error",
} as const

/** The raw step list as chat messages: one tool row per event, with its code, parent and counts as the row's input. */
export function traceMessages(rows: readonly TraceRow[]): UIMessage[] {
  return [
    {
      id: "trace",
      role: "assistant",
      parts: rows.map((r) => ({
        type: `tool-${r.stage}`,
        toolCallId: r.runId,
        state: TOOL_STATE[r.state],
        input: { stage: r.stage, kind: r.kind, parent: r.parentId, state: r.state, counts: r.counts, startedAt: r.startedAt, finishedAt: r.finishedAt },
        ...(r.state === "failed" ? { errorText: "failed" } : {}),
      })),
    },
  ]
}

/**
 * The raw AgentChat trace of a job: every event as the agent chat shows it. For admins only; the caller must check the
 * role on the server before it loads the rows or renders this. Read-only: the input bar is not shown.
 */
export function RawTrace({ rows }: { rows: readonly TraceRow[] }) {
  return (
    <AgentChat messages={traceMessages(rows)} onSend={noop} onStop={noop} status="ready" theme={tutorioTheme} colorMode="auto" slots={{ InputBar: NoInput }} />
  )
}
