import { useEffect, useMemo, useState, useSyncExternalStore, type SyntheticEvent } from "react"
import { AgentChat, tutorioTheme } from "@tutorio/agent-ui"
import { ApprovalCard } from "@tutorio/agent-ui/tutorio"
import { applyEvent, blindSolveMatches, buildMessages, traceStatus, type WireEvent } from "./events"
import { createActivity, createResolver, watchApprovals, type Activity } from "./approvals"
import { isWireEvent, replayRun, type Approval, type TauriBridge } from "./host"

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
    <AgentChat messages={messages} onSend={noop} onStop={noop} status={traceStatus(events)} theme={tutorioTheme} colorMode="light" slots={{ InputBar: NoInput }} />
  )
}

const NOT_BUSY: ReadonlySet<string> = new Set()

/** `busy` holds ids whose decision is in flight; their card is disabled so it cannot be sent twice. */
export function ApprovalList({ approvals, onResolve, busy = NOT_BUSY }: { approvals: readonly Approval[]; onResolve: (id: string, approve: boolean) => Promise<unknown>; busy?: ReadonlySet<string> }) {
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
          disabled={busy.has(a.id)}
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

/** The one Activity the app uses; main.tsx exposes it to council.js as setActive. */
export const paneActivity: Activity = createActivity()

export function RunPane({ bridge, steer = NO_STEER, activity = paneActivity }: { bridge: TauriBridge; steer?: Steer; activity?: Activity }) {
  const [events, setEvents] = useState<WireEvent[]>([])
  const [approvals, setApprovals] = useState<Approval[]>([])
  const [busy, setBusy] = useState<ReadonlySet<string>>(NOT_BUSY)
  const [notice, setNotice] = useState<string | null>(null)
  const [runId, setRunId] = useState("")
  const active = useSyncExternalStore(activity.subscribe, activity.get)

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

  useEffect(
    () => watchApprovals({ active, invoke: bridge.invoke, onItems: setApprovals, onError: setNotice, target: window }),
    [bridge, active],
  )

  const resolve = useMemo(
    () =>
      createResolver({
        invoke: bridge.invoke,
        target: window,
        onBusy: setBusy,
        onResolved: (id) => {
          setApprovals((current) => current.filter((a) => a.id !== id))
          setNotice(null)
        },
        onError: setNotice,
      }),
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
      <ApprovalList approvals={approvals} onResolve={resolve} busy={busy} />
      <PublishGate matched={blindSolveMatches(events)} onPublish={null} />
      <SteerBar steer={steer} />
    </div>
  )
}
