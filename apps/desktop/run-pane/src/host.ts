import { applyEvent, type WireEvent } from "./events"

export type Invoke = (command: string, args?: Record<string, unknown>) => Promise<unknown>

export interface Approval {
  id: string
  agent: string
  action: string
  reason: string
}

/** The same payload council.js sends from its approval dialog (Action::Resolve in council.rs). */
export function resolveApproval(invoke: Invoke, requestId: string, approve: boolean): Promise<unknown> {
  return invoke("council_action", { action: { type: "resolve", requestId, approve } })
}

function isApproval(value: unknown): value is Approval {
  if (typeof value !== "object" || value === null) return false
  const v = value as Record<string, unknown>
  return typeof v.id === "string" && typeof v.agent === "string" && typeof v.action === "string" && typeof v.reason === "string"
}

export async function loadApprovals(invoke: Invoke): Promise<Approval[]> {
  const items = await invoke("council_pending", {})
  return Array.isArray(items) ? items.filter(isApproval) : []
}

function isWireEvent(value: unknown): value is WireEvent {
  if (typeof value !== "object" || value === null) return false
  const v = value as Record<string, unknown>
  return typeof v.runId === "string" && typeof v.stage === "string" && typeof v.state === "string" && typeof v.counts === "object" && v.counts !== null
}

/** Replays a reopened run's logged events, oldest first, through the same reducer as live events. */
export async function replayRun(invoke: Invoke, runId: string): Promise<WireEvent[]> {
  const logged = await invoke("run_log", { runId })
  if (!Array.isArray(logged)) return []
  return logged.filter(isWireEvent).reduce<WireEvent[]>(applyEvent, [])
}

export interface TauriBridge {
  invoke: Invoke
  listen: (event: string, handler: (event: { payload: unknown }) => void) => Promise<() => void>
}

/** `withGlobalTauri` puts the API on window, as app.js reads it. */
export function tauriBridge(): TauriBridge | null {
  const tauri = (window as { __TAURI__?: { core?: { invoke?: Invoke }; event?: { listen?: TauriBridge["listen"] } } }).__TAURI__
  const invoke = tauri?.core?.invoke
  const listen = tauri?.event?.listen
  return invoke && listen ? { invoke, listen } : null
}

export { isWireEvent }
