import { useCallback, useEffect, useMemo, useState, type SyntheticEvent } from "react"
import { AgentChat, tutorioTheme } from "@tutorio/agent-ui"
import { ApprovalCard } from "@tutorio/agent-ui/tutorio"
import { applyEvent, blindSolveMatches, buildMessages, type WireEvent } from "./events"
import { isWireEvent, loadApprovals, replayRun, resolveApproval, type Approval, type TauriBridge } from "./host"

const describe = (cause: unknown): string => (cause instanceof Error ? cause.message : String(cause))
const noop = (): void => undefined
/** The chat's own input bar is replaced: steering has its own bar with a disabled state and a reason. */
const NoInput = (): null => null

export type Steer = { supported: true; send: (text: string) => Promise<void> } | { supported: false; reason: string }

/** No Rust command feeds a running CLI follow-up text yet (agents.rs closes stdin after the prompt), so every CLI reads as unsupported. */
export const NO_STEER: Steer = {
  supported: false,
  reason: "This tutor reads one prompt per run and takes no follow-up input while it works.",
}

export function TraceView({ events }: { events: readonly WireEvent[] }) {
  const messages = useMemo(() => buildMessages(events), [events])
  return (
    <AgentChat messages={messages} onSend={noop} onStop={noop} status="ready" theme={tutorioTheme} colorMode="light" slots={{ InputBar: NoInput }} />
  )
}

export function ApprovalList({ approvals, onResolve }: { approvals: readonly Approval[]; onResolve: (id: string, approve: boolean) => Promise<unknown> }) {
  if (approvals.length === 0) return null
  return (
    <div className="run-pane-approvals">
      {approvals.map((a) => (
        <ApprovalCard
          key={a.id}
          title={`${a.agent} asks to ${a.action}`}
          body={a.reason}
          primary={{ label: "Approve once", onClick: () => void onResolve(a.id, true) }}
          secondary={{ label: "Deny", onClick: () => void onResolve(a.id, false) }}
        />
      ))}
    </div>
  )
}

export function PublishGate({ matched, onPublish }: { matched: boolean; onPublish: (() => void) | null }) {
  const reason = matched
    ? onPublish
      ? "The independent checker's blind solve matches the key."
      : "The blind solve matches. This build publishes by itself after a match, so there is nothing to press."
    : "Publishing waits until the independent checker's blind solve matches the key on every question."
  return (
    <ApprovalCard
      title="Publish this material"
      body={reason}
      primary={{ label: "Publish", onClick: onPublish ?? noop }}
      disabled={!matched || onPublish === null}
    />
  )
}

export async function submitSteer(text: string, steer: Steer): Promise<void> {
  const trimmed = text.trim()
  if (!steer.supported || trimmed === "") return
  await steer.send(trimmed)
}

export function SteerBar({ steer }: { steer: Steer }) {
  const [text, setText] = useState("")
  const [error, setError] = useState<string | null>(null)
  const onSubmit = (event: SyntheticEvent) => {
    event.preventDefault()
    submitSteer(text, steer).then(
      () => { setText(""); setError(null) },
      (cause: unknown) => { setError(describe(cause)) },
    )
  }
  const disabled = !steer.supported
  return (
    <form className="run-pane-steer" onSubmit={onSubmit}>
      <label className="run-pane-sr" htmlFor="run-pane-steer-input">Message to the lead tutor</label>
      <input
        id="run-pane-steer-input"
        type="text"
        value={text}
        disabled={disabled}
        placeholder="Steer the lead tutor"
        aria-describedby="run-pane-steer-note"
        onChange={(e) => { setText(e.target.value) }}
      />
      <button type="submit" disabled={disabled}>Send</button>
      <p id="run-pane-steer-note" role={error ? "alert" : "note"}>{error ?? (steer.supported ? "Sent to the lead while it works." : steer.reason)}</p>
    </form>
  )
}

const APPROVAL_POLL_MS = 3000

export function RunPane({ bridge, steer = NO_STEER }: { bridge: TauriBridge; steer?: Steer }) {
  const [events, setEvents] = useState<WireEvent[]>([])
  const [approvals, setApprovals] = useState<Approval[]>([])
  const [notice, setNotice] = useState<string | null>(null)
  const [runId, setRunId] = useState("")

  useEffect(() => {
    let cancelled = false
    let unlisten: (() => void) | null = null
    bridge.listen("tutorio:run-event", ({ payload }) => {
      if (isWireEvent(payload)) setEvents((current) => applyEvent(current, payload))
    }).then(
      (stop) => { if (cancelled) stop(); else unlisten = stop },
      (cause: unknown) => { setNotice(`Live events are unavailable: ${describe(cause)}`) },
    )
    return () => { cancelled = true; unlisten?.() }
  }, [bridge])

  useEffect(() => {
    let cancelled = false
    const poll = () => {
      loadApprovals(bridge.invoke).then(
        (items) => { if (!cancelled) setApprovals(items) },
        // A failed poll keeps the last list; the next tick retries, as council.js does.
        (cause: unknown) => { if (!cancelled) setNotice(`Approvals could not be loaded: ${describe(cause)}`) },
      )
    }
    poll()
    const timer = setInterval(poll, APPROVAL_POLL_MS)
    return () => { cancelled = true; clearInterval(timer) }
  }, [bridge])

  const resolve = useCallback(
    async (id: string, approve: boolean) => {
      try {
        await resolveApproval(bridge.invoke, id, approve)
        setApprovals((current) => current.filter((a) => a.id !== id))
        setNotice(null)
      } catch (cause) {
        setNotice(`Couldn’t record the decision: ${describe(cause)}`)
      }
    },
    [bridge],
  )

  const reopen = (event: SyntheticEvent) => {
    event.preventDefault()
    const id = runId.trim()
    if (id === "") return
    replayRun(bridge.invoke, id).then(
      (replayed) => { setEvents(replayed); setNotice(replayed.length === 0 ? "No events were logged for that run." : null) },
      (cause: unknown) => { setNotice(`Couldn’t replay the run: ${describe(cause)}`) },
    )
  }

  return (
    <div className="run-pane">
      <form className="run-pane-reopen" onSubmit={reopen}>
        <label htmlFor="run-pane-run-id">Reopen a run</label>
        <input id="run-pane-run-id" type="text" value={runId} placeholder="Run id" onChange={(e) => { setRunId(e.target.value) }} />
        <button type="submit">Replay</button>
      </form>
      {notice ? <p className="run-pane-notice" role="status">{notice}</p> : null}
      <div className="run-pane-trace">
        {events.length === 0 ? <p className="run-pane-empty">No run yet. Start a roadmap, guide or review and its steps appear here.</p> : <TraceView events={events} />}
      </div>
      <ApprovalList approvals={approvals} onResolve={resolve} />
      <PublishGate matched={blindSolveMatches(events)} onPublish={null} />
      <SteerBar steer={steer} />
    </div>
  )
}
