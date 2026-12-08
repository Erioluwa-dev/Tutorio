import type { UIMessage } from "@tutorio/agent-ui"

/** A `tutorio:run-event` payload as the webview receives it: the RunEvent of packages/core with dates as RFC 3339 text. */
export interface WireEvent {
  runId: string
  parentId: string | null
  kind: "stage" | "step" | "tool"
  stage: string
  state: "pending" | "running" | "succeeded" | "failed" | "paused"
  counts: { done: number; total: number; passed?: number | undefined; failed?: number | undefined }
  startedAt: string
  finishedAt: string | null
  toolName?: string | undefined
  args?: Record<string, unknown> | undefined
}

/** A run event is re-emitted as its state changes, so the latest one per runId wins and keeps its first position. */
export function applyEvent(events: readonly WireEvent[], event: WireEvent): WireEvent[] {
  const at = events.findIndex((e) => e.runId === event.runId)
  if (at === -1) return [...events, event]
  return events.map((e, i) => (i === at ? event : e))
}

const TOOL_STATE = {
  pending: "input-streaming",
  running: "input-available",
  paused: "input-available",
  succeeded: "output-available",
  failed: "output-error",
} as const

/** The chat pairs a nested row to its Task row by splitting the id at ":", so a colon inside a run id must not survive. */
const safe = (id: string): string => id.replaceAll(":", "_")

function topAncestor(event: WireEvent, byId: ReadonlyMap<string, WireEvent>): WireEvent {
  let current = event
  const seen = new Set<string>([event.runId])
  for (;;) {
    const parent = current.parentId === null ? undefined : byId.get(current.parentId)
    // A cycle or a parent outside this run (not logged yet) ends the walk instead of looping.
    if (!parent || seen.has(parent.runId)) return current
    seen.add(parent.runId)
    current = parent
  }
}

/**
 * The chat only draws a row as "running" while its status is "streaming"; at "ready" every unfinished row reads as
 * completed or interrupted. So the trace streams while any event has not ended (paused counts: it is still part of a live run).
 */
export function traceStatus(events: readonly WireEvent[]): "streaming" | "ready" {
  return events.some((e) => e.state !== "succeeded" && e.state !== "failed") ? "streaming" : "ready"
}

/**
 * The full Dev Mode trace as one assistant message. A step with children becomes a Task row; every descendant, however
 * deep (a checker under the lead it checks), is listed under its top-level run because the chat nests one level.
 * Tool rows carry their tool name and arguments as the input, so the trace shows what was called and with what.
 */
export function buildMessages(events: readonly WireEvent[]): UIMessage[] {
  const byId = new Map(events.map((e) => [e.runId, e]))
  const hasChild = new Set(events.map((e) => e.parentId).filter((id): id is string => id !== null))
  const parts = events.map((e) => {
    const top = topAncestor(e, byId)
    const isTask = hasChild.has(e.runId) && top.runId === e.runId
    const toolCallId = top.runId === e.runId ? safe(e.runId) : `${safe(top.runId)}:${safe(e.runId)}`
    // The chat has no paused look (it would read as a spinner), so the row says so in its own label.
    const suffix = e.state === "paused" ? " (paused)" : ""
    const name = (e.toolName ?? e.stage) + suffix
    const input = isTask
      ? { description: name, subagent_type: e.stage, paused: e.state === "paused", keepOpen: true }
      : { ...(e.args ?? {}), ...(e.toolName ? {} : { stage: e.stage, kind: e.kind, counts: e.counts }), state: e.state, startedAt: e.startedAt, finishedAt: e.finishedAt }
    return {
      type: isTask ? "tool-Task" : `tool-${name}`,
      toolCallId,
      state: TOOL_STATE[e.state],
      input,
      ...(e.state === "failed" ? { errorText: "failed" } : {}),
    }
  })
  return [{ id: "run", role: "assistant", parts }]
}

/**
 * Whether the independent checker's blind solve agreed with the key on every question (council.rs blind_check). A checker
 * session is a `checker:<agent>` step; it must have finished, with passed equal to total, and none failed. A checker that
 * reports no passed count has not shown a match, so it does not open the gate.
 */
export function blindSolveMatches(events: readonly WireEvent[]): boolean {
  return events.some(
    (e) =>
      e.stage.startsWith("checker:") &&
      e.state === "succeeded" &&
      e.counts.total > 0 &&
      e.counts.passed === e.counts.total &&
      (e.counts.failed ?? 0) === 0,
  )
}
